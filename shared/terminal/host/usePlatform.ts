const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);

const isWindows =
  typeof navigator !== "undefined" && /Win/i.test(navigator.userAgent);

const isGpuTermSupported = isMac || isWindows;

export function usePlatform() {
  return { isMac, isWindows, isGpuTermSupported };
}
