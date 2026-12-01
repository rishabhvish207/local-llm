import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { Copy } from 'lucide-react';
import { safeExternalUrl } from '../../../shared/external-url';

export function CopyText({ text, label = 'Copy text' }: { text: () => string; label?: string }) {
  const [feedback, setFeedback] = useState('');
  return <button className="icon-button" type="button" title={label} aria-label={label} onClick={() => {
    void window.localLLM.copyText(text()).then(() => setFeedback('Copied'), () => setFeedback('Clipboard unavailable'));
  }}><Copy size={14} aria-hidden />{feedback && <span role="status">{feedback}</span>}</button>;
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const pre = useRef<HTMLPreElement>(null);
  return <div className="code-block">
    <div className="code-bar"><span>Code</span><CopyText label="Copy code" text={() => pre.current?.textContent ?? ''} /></div>
    <pre ref={pre}>{children}</pre>
  </div>;
}

function ExternalLink({ href, children }: { href?: string; children?: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const link = safeExternalUrl(href);
  if (!link) return <span>{children}</span>;
  return <><a href={link} title={link} onClick={(event) => {
    event.preventDefault();
    void window.localLLM.openLink(link).catch(() => setFailed(true));
  }}>{children}</a>{failed && <span role="status"> Browser unavailable</span>}</>;
}

export function Markdown({ content, streaming = false }: { content: string; streaming?: boolean }) {
  return <div className="markdown"><ReactMarkdown skipHtml disallowedElements={['img']}
    urlTransform={(url) => safeExternalUrl(url) ?? ''}
    remarkPlugins={[remarkGfm]} rehypePlugins={streaming ? [] : [[rehypeHighlight, { detect: false, ignoreMissing: true }]]}
    components={{ a: ({ href, children }) => <ExternalLink href={href}>{children}</ExternalLink>, pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
      table: ({ children }) => <div className="markdown-table"><table>{children}</table></div> }}>
    {content}
  </ReactMarkdown></div>;
}
