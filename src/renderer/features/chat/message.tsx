import type { ChatMessage } from '../../../shared/desktop';
import { CopyText, Markdown } from './markdown';

const labels = { finished: 'Finished', length: 'Output limit reached', stopped: 'Stopped', failed: 'Failed', timeout: 'Timeout', interrupted: 'Interrupted' };

export function ChatBubble({ message, streaming = false, recover }: { message: ChatMessage; streaming?: boolean; recover?: (action: 'continue' | 'retry') => void }) {
  const generation = message.generation;
  return <article className={`bubble ${message.role}`}>
    <div className="message-heading"><h3>{message.role === 'user' ? 'You' : 'Local model'}</h3>
      {message.content && !streaming && <CopyText text={() => message.content} />}</div>
    {message.reasoning && <details className="reasoning"><summary>{streaming ? 'Thinking · generating' : 'Thinking'}</summary><Markdown content={message.reasoning} streaming={streaming} /></details>}
    {message.role === 'assistant' ? <Markdown content={message.content} streaming={streaming} /> : <p className="prompt-text">{message.content}</p>}
    {generation && <div className="generation-outcome" role={generation.reason === 'failed' || generation.reason === 'timeout' ? 'alert' : 'status'}>
      <span>{labels[generation.reason]}</span>
      {generation.detail && <span>{generation.detail}</span>}
      {!!generation.metrics?.omittedTurns && <span>{generation.metrics.omittedTurns} earlier turns omitted to fit context</span>}
      {recover && generation.reason !== 'finished' && <button type="button" className="secondary" onClick={() => recover(message.content ? 'continue' : 'retry')}>
        {message.content ? 'Continue' : 'Retry'}</button>}
    </div>}
  </article>;
}
