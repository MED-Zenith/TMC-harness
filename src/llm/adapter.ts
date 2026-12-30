import type { LlmAdapter, LlmRequest, LlmResponse } from './types.js';
import { routeModel } from './modelRouter.js';

export async function completeWithRouter(
  adapter: LlmAdapter,
  request: LlmRequest
): Promise<LlmResponse> {
  const model = routeModel(request);
  const reqWithModel: LlmRequest = {
    ...request,
    preferredModel: model,
    metadata: {
      ...(request.metadata || {}),
      routedModel: model,
    },
  };
  return await adapter.complete(reqWithModel);
}
