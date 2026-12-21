#include <jni.h>
#include <llama.h>
#include <algorithm>
#include <atomic>
#include <memory>
#include <string>
#include <vector>

static std::atomic<bool> cancelled{false};
static bool interrupted(void *) { return cancelled.load(); }

extern "C" JNIEXPORT void JNICALL
Java_io_github_rishabhvish207_localllm_MainActivity_cancelNative(JNIEnv *, jobject, jboolean stop) {
    cancelled = stop;
}

static std::string bytes(JNIEnv *env, jbyteArray data) {
    std::string value(env->GetArrayLength(data), '\0');
    env->GetByteArrayRegion(data, 0, value.size(), reinterpret_cast<jbyte *>(value.data()));
    return value;
}

extern "C" JNIEXPORT jstring JNICALL
Java_io_github_rishabhvish207_localllm_MainActivity_generateNative(
    JNIEnv *env, jobject activity, jbyteArray file, jobjectArray input, jint threads, jint limit) {
    auto status = [env](const char *text) { return env->NewStringUTF(text); };
    try {
        static const bool initialized = [] { llama_backend_init(); return true; }();
        (void) initialized;
        auto params = llama_model_default_params();
        params.n_gpu_layers = 0;
        params.progress_callback = [](float, void *) { return !cancelled.load(); };
        std::unique_ptr<llama_model, decltype(&llama_model_free)> model(
            llama_model_load_from_file(bytes(env, file).c_str(), params), llama_model_free);
        if (!model) return status(cancelled ? "Stopped" : "Cannot load this GGUF. Try a smaller compatible chat model.");
        const auto *vocab = llama_model_get_vocab(model.get());
        const char *format = llama_model_chat_template(model.get(), nullptr);
        if (!format) return status("Choose an instruct GGUF with a chat template.");
        auto config = llama_context_default_params();
        config.n_ctx = std::min(2048, llama_model_n_ctx_train(model.get()));
        config.n_batch = 256;
        config.n_threads = config.n_threads_batch = threads;
        config.abort_callback = interrupted;
        if (config.n_ctx < 256) return status("Model context is too small.");
        std::vector<std::string> contents;
        for (int i = 0; i < env->GetArrayLength(input); ++i) {
            auto data = static_cast<jbyteArray>(env->GetObjectArrayElement(input, i));
            contents.push_back(bytes(env, data));
            env->DeleteLocalRef(data);
        }
        std::vector<llama_chat_message> messages;
        if (!contents.front().empty()) messages.push_back({"system", contents.front().c_str()});
        size_t first = messages.size();
        for (size_t i = 1; i < contents.size(); ++i)
            messages.push_back({i % 2 ? "user" : "assistant", contents[i].c_str()});
        std::vector<char> prompt(512 * 1024);
        std::vector<llama_token> tokens(config.n_ctx);
        int count;
        while (true) {
            int size = llama_chat_apply_template(format, messages.data(), messages.size(), true, prompt.data(), prompt.size());
            if (size <= 0 || size > (int) prompt.size()) return status("Unsupported chat template or oversized conversation.");
            count = llama_tokenize(vocab, prompt.data(), size, tokens.data(), tokens.size(), true, true);
            if (count > 0 && count + 64 < (int) config.n_ctx) break;
            if (messages.size() < first + 3) return status("Context full. Shorten the message or instructions.");
            messages.erase(messages.begin() + first, messages.begin() + first + 2);
        }
        std::unique_ptr<llama_context, decltype(&llama_free)> ctx(llama_init_from_model(model.get(), config), llama_free);
        if (!ctx) return status("Insufficient memory for inference.");
        std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)> sampler(llama_sampler_init_greedy(), llama_sampler_free);
        auto notify = env->GetMethodID(env->GetObjectClass(activity), "onToken", "([B)V");
        for (int pos = 0; pos < count; pos += 256) {
            if (cancelled) return status("Stopped");
            if (llama_decode(ctx.get(), llama_batch_get_one(tokens.data() + pos, std::min(256, count - pos))))
                return status(cancelled ? "Stopped" : "Prompt evaluation failed.");
        }
        for (int i = 0; i < limit && !cancelled; ++i) {
            if (count + i >= (int)config.n_ctx) return status("Context full");
            auto token = llama_sampler_sample(sampler.get(), ctx.get(), -1);
            if (llama_vocab_is_eog(vocab, token)) return status("");
            char piece[4096];
            int size = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, false);
            if (size < 0) return status("Cannot decode this token.");
            auto part = env->NewByteArray(size);
            env->SetByteArrayRegion(part, 0, size, reinterpret_cast<jbyte *>(piece));
            env->CallVoidMethod(activity, notify, part);
            env->DeleteLocalRef(part);
            if (env->ExceptionCheck()) return nullptr;
            if (llama_decode(ctx.get(), llama_batch_get_one(&token, 1)))
                return status(cancelled ? "Stopped" : "Inference failed.");
        }
        return status(cancelled ? "Stopped" : "Output limit reached");
    } catch (...) { return status("Model error. Try a smaller GGUF."); }
}
