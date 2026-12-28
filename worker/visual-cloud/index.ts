import { DurableObject } from 'cloudflare:workers';
import { CpuBridge, routeCpu, type CpuEnv } from './bridge';

export class VisualMatcher extends DurableObject<CpuEnv> {
  private bridge?: CpuBridge;

  fetch(request: Request) {
    if (!this.ctx.container) return new Response(null, {status:503, headers:{'Cache-Control':'no-store'}});
    this.bridge ??= new CpuBridge(this.ctx.container, this.env.VISUAL_TOKEN, this.env.VISUAL_KEEP_WARM === '1');
    return this.bridge.fetch(request);
  }
}

export default { fetch: routeCpu } satisfies ExportedHandler<CpuEnv>;
