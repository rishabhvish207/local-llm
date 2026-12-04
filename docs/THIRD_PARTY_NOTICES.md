# Third-party notices

- The [llama.cpp Windows CPU build](https://github.com/ggml-org/llama.cpp/releases/tag/b12900) is distributed under the MIT license. The archive includes LLVM OpenMP. Both license texts are included alongside `llama-server.exe` in the installer resources.
- Windows GPU builds include the pinned llama.cpp CUDA 12.4 and Vulkan components. The NVIDIA CUDA Runtime and cuBLAS redistributables are covered by the [NVIDIA CUDA Toolkit license](https://docs.nvidia.com/cuda/archive/12.4.1/pdf/EULA.pdf). The license is included with the CUDA components. Graphics drivers come from the operating system or device vendor.
- Electron and Chromium include their licenses in the packaged application directory.
- Assistant Markdown uses [react-markdown](https://github.com/remarkjs/react-markdown) and [remark-gfm](https://github.com/remarkjs/remark-gfm), both MIT. Code highlighting uses [rehype-highlight](https://github.com/rehypejs/rehype-highlight), MIT, and [highlight.js](https://github.com/highlightjs/highlight.js), BSD-3-Clause.
- The optional test model is [SmolLM2-135M-Instruct](https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct), distributed under Apache 2.0. The pinned test file is the [GGUF conversion by bartowski](https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF). The installer leaves model downloads to the user.

- The optional research panel uses the Wikimedia Action API. Wikipedia excerpts include links to the original articles and their contributors. See [Wikimedia's terms for content licensing and attribution](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use#7._Licensing_of_Content).
