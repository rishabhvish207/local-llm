import type { ModelInfo } from './desktop';

export function selectModel(models: Pick<ModelInfo, 'id' | 'available' | 'name'>[], preferred?: {
  chat?: string; profile?: string | null; manual?: string; verified?: string;
}): { id: string; unavailable?: string } {
  const available = (id?: string | null) => id && models.some((model) => model.id === id && model.available) ? id : '';
  const firstChoice = preferred?.chat || preferred?.profile || preferred?.manual;
  const id = available(preferred?.chat) || available(preferred?.profile) || available(preferred?.manual) ||
    available(preferred?.verified) || models.find((model) => model.available)?.id || '';
  const unavailable = firstChoice && !available(firstChoice)
    ? models.find((model) => model.id === firstChoice)?.name ?? 'The previously selected model'
    : undefined;
  return { id, unavailable };
}
