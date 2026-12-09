const localEndpoint = "ws://127.0.0.1:8787/ws";
const configuredEndpoint = process.env.NEXT_PUBLIC_ROBOT_WS_URL?.trim();

export function defaultRobotEndpoint(pageUrl?: string): string {
  if (!pageUrl) return configuredEndpoint || localEndpoint;
  const page = new URL(pageUrl);
  const sameOrigin = `${page.protocol === "https:" ? "wss:" : "ws:"}//${page.host}/robot-ws`;
  if (!configuredEndpoint) {
    if (
      page.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(page.hostname)
    )
      return `ws://${page.hostname}:8787/ws`;
    return sameOrigin;
  }
  if (configuredEndpoint.startsWith("/"))
    return new URL(configuredEndpoint, sameOrigin).toString();
  try {
    const configured = new URL(configuredEndpoint);
    // Old localhost defaults cannot work from a hosted HTTPS page. Use its secure bridge.
    if (
      page.protocol === "https:" &&
      configured.protocol === "ws:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(configured.hostname)
    )
      return sameOrigin;
  } catch {
    /* Keep invalid explicit configuration visible for validation. */
  }
  return configuredEndpoint;
}
export const subscribeToPage = () => () => {};
export const currentRobotEndpoint = () =>
  defaultRobotEndpoint(window.location.href);
export const serverRobotEndpoint = () => defaultRobotEndpoint();
