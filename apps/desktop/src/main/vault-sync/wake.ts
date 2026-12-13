/**
 * 跨模块唤醒 Vault 同步的最小注册点。
 *
 * 同步循环在 device-link/index.ts 里创建，直接互相 import 会形成 main 进程模块环；
 * 这里只保存一个回调，谁需要唤醒就调 wakeVaultSync()。
 */
let waker: (() => void) | null = null;
export function setVaultSyncWaker(next: (() => void) | null): void { waker = next; }
export function wakeVaultSync(): void { waker?.(); }
