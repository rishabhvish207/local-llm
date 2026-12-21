import type { ChatMessage } from '../../../shared/desktop';
import { Pencil, RotateCcw, Volume2 } from 'lucide-react';
import { CopyText, Markdown } from './markdown';
import { Citation } from './research';

const labels = { finished: 'Finished', length: 'Output limit reached', context: 'Context full', stopped: 'Stopped', failed: 'Failed', timeout: 'Timeout', interrupted: 'Interrupted' };

export function ChatBubble({ message, streaming = false, recover, edit, regenerate, read }: { message: ChatMessage; streaming?: boolean;
  recover?: (action: 'continue' | 'retry') => void; edit?: () => void; regenerate?: () => void; read?: () => void }) {
  const generation = message.generation;
  return <article className={`bubble ${message.role}`}>
    <div className="message-heading"><h3>{message.role === 'user' ? 'You' : 'Local model'}</h3>
      <div className="message-actions">{edit && <button type="button" className="icon-button" title="Edit and branch" aria-label="Edit and branch" onClick={edit}><Pencil size={14} aria-hidden /></button>}
        {regenerate && <button type="button" className="icon-button" title="Regenerate in a branch" aria-label="Regenerate in a branch" onClick={regenerate}><RotateCcw size={14} aria-hidden /></button>}
        {read && <button type="button" className="icon-button" title={message.content.length > 4000 ? 'Read the first 4,000 characters' : 'Read aloud'}
          aria-label={message.content.length > 4000 ? 'Read the first 4,000 characters' : 'Read aloud'} onClick={read}><Volume2 size={14} aria-hidden /></button>}
        {message.content && !streaming && <CopyText text={() => message.content} />}</div></div>
    {message.reasoning && <details className="reasoning"><summary>{streaming ? 'Thinking · generating' : 'Thinking'}</summary><Markdown content={message.reasoning} streaming={streaming} /></details>}
    {message.role === 'assistant' ? <Markdown content={message.content} streaming={streaming} /> : <p className="prompt-text">{message.content}</p>}
    {!!message.attachments?.length && <div className="attachment-list">{message.attachments.map((file) => <details key={file.id}>
      <summary>{file.name}</summary>{file.source && <Citation source={file.source} title={file.name} />}<pre>{file.text}</pre></details>)}</div>}
    {message.images?.map((image) => <figure className="message-image" key={image.id}><img src={image.dataUrl} alt={image.name} />
      <figcaption>{image.name} · {image.width} × {image.height}</figcaption></figure>)}
    {generation && <div className="generation-outcome" role={generation.reason === 'failed' || generation.reason === 'timeout' ? 'alert' : 'status'}>
      <span>{labels[generation.reason]}</span>
      {generation.detail && <span>{generation.detail}</span>}
      {(generation.metrics?.segments ?? 0) > 1 && <span>{generation.metrics?.segments} segments · {generation.metrics?.outputTokens} output tokens</span>}
      {generation.metrics?.trimmedAnswer && <span>Earlier reply text omitted from the continuation context</span>}
      {!!generation.metrics?.omittedTurns && <span>{generation.metrics.omittedTurns} earlier turns omitted to fit context</span>}
      {recover && generation.reason !== 'finished' && <button type="button" className="secondary" onClick={() => recover(message.content ? 'continue' : 'retry')}>
        {message.content ? 'Continue' : 'Retry'}</button>}
    </div>}
  </article>;
}
