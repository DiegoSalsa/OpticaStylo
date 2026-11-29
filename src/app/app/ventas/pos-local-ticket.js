const MAX_LINES = 100;
const MAX_AGE = 8 * 60 * 60 * 1000;
const PRODUCT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function readLocalTicket(key) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (!saved || !Number.isFinite(saved.savedAt) || Date.now() - saved.savedAt > MAX_AGE
      || !Array.isArray(saved.items) || saved.items.length > MAX_LINES) return [];
    return saved.items.filter((item) => PRODUCT_ID.test(item.productId) && Number.isInteger(item.quantity) && item.quantity > 0 && item.quantity <= 1000
      && (!item.mount || (item.mount.source === "CUSTOMER_FRAME" && item.mount.frameProductId === null)
        || (item.mount.source === "SOLD_FRAME" && PRODUCT_ID.test(item.mount.frameProductId))));
  } catch {
    return [];
  }
}

export function writeLocalTicket(key, lines) {
  try {
    if (!lines.length) sessionStorage.removeItem(key);
    else if (lines.length > MAX_LINES) return false;
    else sessionStorage.setItem(key, JSON.stringify({
      savedAt: Date.now(),
      items: lines.map(({ id, quantity, mount }) => ({ productId: id, quantity, mount })),
    }));
    return true;
  } catch {
    return false;
  }
}

export function readLocalBranch(userId) {
  try {
    return sessionStorage.getItem(`stylo.pos.branch:${userId}`);
  } catch {
    return null;
  }
}

export function writeLocalBranch(userId, branchId) {
  try {
    sessionStorage.setItem(`stylo.pos.branch:${userId}`, branchId);
  } catch {}
}
