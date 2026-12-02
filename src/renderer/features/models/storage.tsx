import type { LibraryStatus } from '../../../shared/desktop';
import { application } from '../../../shared/branding';

export const capacity = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB`
  : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MiB`
    : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes.toLocaleString()} B`;

export function StorageOverview({ library }: { library?: LibraryStatus }) {
  if (!library) return <p className="muted">Set up a library to see the storage breakdown.</p>;
  const { path, space, usage } = library;
  return <>
    <p className="path">{path}</p>
    {space && <div className="storage-overview">
      <progress aria-label="Volume used" value={space.usedBytes} max={space.totalBytes} />
      <dl className="storage-grid">
        <div><dt>Volume capacity</dt><dd>{capacity(space.totalBytes)}</dd></div>
        <div><dt>Volume used</dt><dd>{capacity(space.usedBytes)}</dd></div>
        <div><dt>Available to you</dt><dd>{capacity(space.freeBytes)}</dd></div>
        {usage && <>
          <div><dt>Managed GGUF files</dt><dd>{capacity(usage.managedBytes)}</dd></div>
          <div><dt>Incomplete files</dt><dd>{capacity(usage.partialBytes)}</dd></div>
          <div><dt>Download metadata</dt><dd>{capacity(usage.sidecarBytes)}</dd></div>
          <div><dt>External references</dt><dd>{capacity(usage.externalBytes)}</dd></div>
          <div><dt>External vision projectors</dt><dd>{capacity(usage.projectorBytes)}</dd></div>
        </>}
      </dl>
      {usage ? <p className="muted">File sizes are logical bytes. External references are listed separately from files managed by {application.name}.</p>
        : <p className="muted">The library breakdown is unavailable.</p>}
    </div>}
  </>;
}
