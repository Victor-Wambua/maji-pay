/**
 * Network guard. No test may reach a live gateway (or anything else): any call to the global fetch that has not been
 * replaced by an injected fake fails loudly. Loaded before every test file (see the npm scripts) and by the helpers.
 */
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  throw new Error(`Tests must not use the network: ${url}`);
}) as typeof fetch;
