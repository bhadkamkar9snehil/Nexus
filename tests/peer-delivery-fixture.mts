import { deliveryCapability, receive } from '../peers.mjs';

export async function peerDelivery(root: string, init: { headers: Record<string, string>; body: string }) {
  const payload = JSON.parse(init.body);
  const authorization = init.headers.Authorization;
  if (payload.deliveryProbe === 1) {
    const result = await deliveryCapability(root, authorization, payload, false);
    return new Response(JSON.stringify(result.json ?? {}), { status: result.status });
  }
  let receipt: unknown;
  const status = await receive(root, authorization, payload, undefined, {
    onReceipt: (value: unknown) => { receipt = value; },
  });
  return new Response(receipt ? JSON.stringify(receipt) : null, { status });
}
