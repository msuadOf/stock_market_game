/** Worker 内的单调毫秒数。跨 Worker 传递期限时加上本 Worker 的原点。 */
export const monotonicNow = (): number => performance.now();
export const timeOrigin = (): number => performance.timeOrigin;
