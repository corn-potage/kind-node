import { vi } from 'vitest';

type HttpRoute = (request: Request) => Response | Promise<Response>;

export const mockFetch = (routes: Record<string, HttpRoute>) =>
  vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    const route = `${request.method} ${request.url}`;
    if (!Object.hasOwn(routes, route)) {
      throw new Error(`Unexpected HTTP request: ${route}`);
    }
    return routes[route](request);
  });
