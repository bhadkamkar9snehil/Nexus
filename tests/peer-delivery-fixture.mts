import { deliveryCapability, peerProcessingReceipt, receive, takeReports } from '../peers.mjs';

export async function peerDelivery(root: string, init: { headers: Record<string, string>; body: string }) {
  const payload = JSON.parse(init.body);
  const authorization = init.headers.Authorization;
  if (payload.deliveryProbe === 1) {
    const result = await deliveryCapability(root, authorization, payload, false);
    return new Response(JSON.stringify(result.json ?? {}), { status: result.status });
  }
  if (payload.processingReceipt === 1 || payload.processingReports === 1) {
    const result: { status: number; json?: unknown } = payload.processingReceipt === 1 ? await peerProcessingReceipt(root, authorization, payload, { reports: true }) : await takeReports(root, authorization, payload);
    return new Response(JSON.stringify(result.json ?? {}), { status: result.status });
  }
  let receipt: unknown;
  const status = await receive(root, authorization, payload, undefined, {
    onReceipt: (value: unknown) => { receipt = value; },
  });
  return new Response(receipt ? JSON.stringify(receipt) : null, { status });
}
