import type { RuntimeExecution } from '../../../shared/desktop';

export function RuntimePlacement({ execution }: { execution: RuntimeExecution }) {
  return <div className="runtime-placement">
    <span>{execution.backend}{execution.device && ' · ' + execution.device}</span>
    {execution.gpuLayers !== undefined && execution.cpuLayers !== undefined &&
      <span>{execution.gpuLayers} GPU / {execution.cpuLayers} CPU layers</span>}
    {execution.gpuBufferMiB !== undefined && <span>{Math.round(execution.gpuBufferMiB)} MiB reported GPU buffers</span>}
    {execution.deviceFreeMiB !== undefined && <span>{execution.deviceFreeMiB} / {execution.deviceTotalMiB} MiB VRAM free before loading</span>}
    <span>{execution.hostFreeMiB.toLocaleString()} MiB RAM free before loading</span>
    {execution.fallback && <p role="status" className="notice">{execution.fallback} Running on {execution.backend}.</p>}
  </div>;
}
