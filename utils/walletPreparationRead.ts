// The random-output route has an 85-second server deadline. Leave time to read
// its response, and share the wall-clock budget across a send's preparation.
export const WALLET_PREPARATION_TIMEOUT_MS = 90_000;

export class WalletPreparationInterrupted extends Error {}

export async function readWalletPreparationJson(
  url: string,
  options: RequestInit,
  deadline = Date.now() + WALLET_PREPARATION_TIMEOUT_MS,
): Promise<{ response: Response; data: any }> {
  const controller = new AbortController();
  const page = typeof document === 'undefined' ? undefined : document;
  const timeoutError = () => new WalletPreparationInterrupted('Wallet network lookup timed out. Please try again.');
  const hiddenError = () => new WalletPreparationInterrupted('Wallet preparation was interrupted. Reopen the wallet and try again.');
  if (Date.now() >= deadline) throw timeoutError();
  if (page?.visibilityState === 'hidden') throw hiddenError();

  let interruption: WalletPreparationInterrupted | undefined;
  const abort = (error: WalletPreparationInterrupted) => {
    interruption = error;
    controller.abort();
  };
  const visibilityChanged = () => {
    if (page?.visibilityState === 'hidden') abort(hiddenError());
    else if (Date.now() >= deadline) abort(timeoutError());
  };
  const timer = setTimeout(() => abort(timeoutError()), deadline - Date.now());
  page?.addEventListener('visibilitychange', visibilityChanged);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(error => {
      if (response.ok) throw error;
      return null;
    });
    if (interruption) throw interruption;
    if (Date.now() >= deadline) throw timeoutError();
    return { response, data };
  } catch (error) {
    throw interruption || error;
  } finally {
    clearTimeout(timer);
    page?.removeEventListener('visibilitychange', visibilityChanged);
  }
}
