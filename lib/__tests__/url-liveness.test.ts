// The URL verifier fetches addresses that users typed in. These tests cover
// the ways such a URL can lead somewhere it must not go.

import { createServer } from "node:http";
import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { describe, expect, it } from "vitest";
import {
  MAX_REDIRECTS,
  NON_PUBLIC_ADDRESS,
  classifyFetchError,
  fetchOnce,
  nodeRequest,
  publicOnlyLookup,
  verifyOne,
  type FetchDeps,
} from "../url-liveness";
import { isPublicHttpUrl, isPublicIpAddress } from "../user-scores";

describe("isPublicHttpUrl", () => {
  it.each([
    "https://www.congress.gov/bill/74",
    "http://example.com",
    "https://example.com:8443/path?q=1",
    "https://8.8.8.8/",
    "https://sub.domain.example.org./", // trailing dot on a public name
  ])("accepts %s", (url) => expect(isPublicHttpUrl(url)).toBe(true));

  it.each([
    "ftp://example.com/file",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "not a url",
    "http://localhost/",
    "http://localhost./",
    "http://LOCALHOST:3000/",
    "http://app.localhost/",
    "http://127.0.0.1/",
    "http://127.1/", // the URL parser expands this to 127.0.0.1
    "http://2130706433/", // decimal form of 127.0.0.1
    "http://0x7f.0.0.1/",
    "http://10.0.0.5/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/", // cloud metadata
    "http://100.64.0.1/",
    "http://0.0.0.0/",
    "http://224.0.0.1/",
    "http://[::1]/",
    "http://[fe80::1]/",
  ])("rejects %s", (url) => expect(isPublicHttpUrl(url)).toBe(false));

  it("keeps the edges of the private ranges public", () => {
    for (const url of ["http://172.15.0.1/", "http://172.32.0.1/", "http://100.63.0.1/", "http://11.0.0.1/"]) {
      expect(isPublicHttpUrl(url), url).toBe(true);
    }
  });
});

describe("isPublicIpAddress", () => {
  it.each(["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2001:db8::1"])(
    "treats %s as public",
    (address) => expect(isPublicIpAddress(address)).toBe(true)
  );
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "192.168.0.10",
    "169.254.169.254",
    "0.0.0.0",
    "::1",
    "::",
    "fe80::1",
    "fd12:3456:789a::1",
    "fc00::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "64:ff9b::7f00:1",
    "not-an-address",
    "",
  ])("treats %s as not public", (address) => expect(isPublicIpAddress(address)).toBe(false));
  it("judges an IPv4-mapped address by the IPv4 address inside it", () => {
    expect(isPublicIpAddress("::ffff:8.8.8.8")).toBe(true);
  });
});

// --- fetchOnce with a scripted network -------------------------------------

type Step = { status: number; location?: string } | Error;

function scripted(steps: Record<string, Step>) {
  const requested: string[] = [];
  const deps: FetchDeps = {
    request: async (url) => {
      requested.push(url);
      const step = steps[url];
      if (!step) throw new Error(`unexpected request to ${url}`);
      if (step instanceof Error) throw step;
      return { status: step.status, location: step.location ?? null };
    },
  };
  return { deps, requested };
}

const withCode = (message: string, code: string) => Object.assign(new Error(message), { code });

describe("fetchOnce", () => {
  it("verifies a plain 200", async () => {
    const { deps } = scripted({ "https://example.com/a": { status: 200 } });
    expect(await fetchOnce("https://example.com/a", "HEAD", "ua", deps)).toEqual({
      outcome: "verified",
      httpStatus: 200,
    });
  });

  it("follows redirects, resolving a relative Location", async () => {
    const { deps, requested } = scripted({
      "https://example.com/a": { status: 301, location: "/b" },
      "https://example.com/b": { status: 302, location: "https://other.example/c" },
      "https://other.example/c": { status: 200 },
    });
    expect((await fetchOnce("https://example.com/a", "GET", "ua", deps)).outcome).toBe("verified");
    expect(requested).toEqual([
      "https://example.com/a",
      "https://example.com/b",
      "https://other.example/c",
    ]);
  });

  it.each([
    "http://127.0.0.1:8080/admin",
    "http://169.254.169.254/latest/meta-data/",
    "http://localhost/",
    "http://10.0.0.1/",
    "file:///etc/passwd",
  ])("refuses a redirect to %s without requesting it", async (target) => {
    const { deps, requested } = scripted({
      "https://example.com/a": { status: 302, location: target },
    });
    const result = await fetchOnce("https://example.com/a", "GET", "ua", deps);
    expect(result).toMatchObject({ outcome: "failed", errorKind: "ssrf-blocked" });
    expect(result.errorMessage).toContain("Redirect blocked");
    expect(requested).toEqual(["https://example.com/a"]);
  });

  it("reports a hostname that resolves to a private address as blocked", async () => {
    // What publicOnlyLookup makes the connection fail with.
    const { deps } = scripted({
      "https://internal.example.com/": withCode(
        "internal.example.com resolves to a non-public address",
        NON_PUBLIC_ADDRESS
      ),
    });
    expect(await fetchOnce("https://internal.example.com/", "HEAD", "ua", deps)).toMatchObject({
      outcome: "failed",
      errorKind: "ssrf-blocked",
    });
  });

  it(`stops after ${MAX_REDIRECTS} redirects`, async () => {
    const steps: Record<string, Step> = {};
    for (let i = 0; i <= MAX_REDIRECTS + 2; i++) {
      steps[`https://example.com/${i}`] = { status: 302, location: `https://example.com/${i + 1}` };
    }
    const { deps, requested } = scripted(steps);
    const result = await fetchOnce("https://example.com/0", "GET", "ua", deps);
    expect(result).toMatchObject({ outcome: "failed", errorKind: "too-many-redirects" });
    // The original request plus MAX_REDIRECTS hops, and no more.
    expect(requested).toHaveLength(MAX_REDIRECTS + 1);
  });

  it("classifies 4xx and 5xx", async () => {
    const { deps } = scripted({
      "https://example.com/404": { status: 404 },
      "https://example.com/500": { status: 500 },
    });
    expect(await fetchOnce("https://example.com/404", "GET", "ua", deps)).toMatchObject({
      errorKind: "client-error",
      httpStatus: 404,
    });
    expect(await fetchOnce("https://example.com/500", "GET", "ua", deps)).toMatchObject({
      errorKind: "server-error",
      httpStatus: 500,
    });
  });

  it("reports a thrown network error by its code", async () => {
    const dnsFailure = withCode("getaddrinfo ENOTFOUND nope.example", "ENOTFOUND");
    const { deps } = scripted({ "https://nope.example/": dnsFailure });
    expect((await fetchOnce("https://nope.example/", "HEAD", "ua", deps)).errorKind).toBe("dns");
  });
});

describe("verifyOne", () => {
  it("does not escalate a blocked redirect to further requests", async () => {
    const { deps, requested } = scripted({
      "https://example.com/a": { status: 302, location: "http://127.0.0.1/" },
    });
    const result = await verifyOne("https://example.com/a", deps);
    expect(result.errorKind).toBe("ssrf-blocked");
    expect(requested).toEqual(["https://example.com/a"]);
  });

  it("short-circuits a non-public URL without any request", async () => {
    const { deps, requested } = scripted({});
    expect((await verifyOne("http://127.0.0.1/", deps)).errorKind).toBe("ssrf-blocked");
    expect(requested).toEqual([]);
  });
});

describe("publicOnlyLookup", () => {
  const lookup = (hostname: string, all: boolean) =>
    new Promise<{ err: NodeJS.ErrnoException | null; address: unknown }>((resolve) => {
      publicOnlyLookup(hostname, { all }, (err, address) => resolve({ err, address }));
    });

  it("refuses a name that resolves to loopback, so no connection is made", async () => {
    // "localhost" resolves without the network on every platform.
    for (const all of [true, false]) {
      const { err } = await lookup("localhost", all);
      expect(err?.code).toBe(NON_PUBLIC_ADDRESS);
    }
  });

  it("stops the verifier's own HTTP client before it connects", async () => {
    // A server on loopback, reached by name. The URL check would refuse
    // "localhost" first; calling the request function directly shows that the
    // connection itself is refused when a name resolves to a private address,
    // which is what protects against names the URL check cannot judge.
    let connections = 0;
    const server = createServer((_req, res) => res.end("secret"));
    server.on("connection", () => {
      connections += 1;
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const attempt = nodeRequest(`http://localhost:${port}/`, {
        method: "GET",
        headers: {},
        signal: new AbortController().signal,
      });
      await expect(attempt).rejects.toMatchObject({ code: NON_PUBLIC_ADDRESS });
      expect(connections).toBe(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("is what the verifier reports as blocked", () => {
    const err = withCode("x resolves to a non-public address", NON_PUBLIC_ADDRESS);
    expect(classifyFetchError(err).errorKind).toBe("ssrf-blocked");
  });
});

describe("nodeRequest always settles", () => {
  // Reaches a raw TCP server on loopback, which publicOnlyLookup would refuse.
  const toLoopback: typeof publicOnlyLookup = (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
    else callback(null, "127.0.0.1", 4);
  };

  async function withServer<T>(
    onConnection: (socket: Socket) => void,
    run: (url: string, connections: () => number) => Promise<T>
  ): Promise<T> {
    const sockets: Socket[] = [];
    const server = createTcpServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => undefined);
      onConnection(socket);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      return await run(`http://verifier.test:${port}/`, () => sockets.length);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  }

  const init = (signal = new AbortController().signal) => ({
    method: "GET" as const,
    headers: {},
    signal,
  });

  it("an ordinary response", async () => {
    const result = await withServer(
      (socket) => socket.end("HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 0\r\n\r\n"),
      (url) => nodeRequest(url, init(), toLoopback)
    );
    expect(result).toEqual({ status: 302, location: "/next" });
  });

  it("a 101 Switching Protocols response", async () => {
    const result = await withServer(
      (socket) =>
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
        ),
      (url) => nodeRequest(url, init(), toLoopback)
    );
    expect(result).toEqual({ status: 101, location: null });
  });

  it("a connection closed with no response", async () => {
    await withServer(
      (socket) => socket.destroy(),
      (url) => expect(nodeRequest(url, init(), toLoopback)).rejects.toBeInstanceOf(Error)
    );
  });

  it("a server that never answers, once the caller aborts", async () => {
    await withServer(
      () => undefined, // accept and say nothing
      async (url) => {
        const controller = new AbortController();
        const started = Date.now();
        const attempt = nodeRequest(url, init(controller.signal), toLoopback);
        setTimeout(() => controller.abort(), 50);
        const err = await attempt.then(
          () => null,
          (e: unknown) => e
        );
        expect(Date.now() - started).toBeLessThan(2000);
        expect(classifyFetchError(err).errorKind).toBe("timeout");
      }
    );
  });

  it("a signal that is already aborted, without connecting", async () => {
    await withServer(
      () => undefined,
      async (url, connections) => {
        const controller = new AbortController();
        controller.abort();
        await expect(nodeRequest(url, init(controller.signal), toLoopback)).rejects.toMatchObject({
          code: "ABORT_ERR",
        });
        expect(connections()).toBe(0);
      }
    );
  });
});

describe("classifyFetchError", () => {
  it.each([
    ["ENOTFOUND", "dns"],
    ["CERT_HAS_EXPIRED", "tls"],
    ["ECONNREFUSED", "fetch-error"],
  ])("code on the error itself (node:http): %s → %s", (code, kind) => {
    expect(classifyFetchError(withCode("boom", code)).errorKind).toBe(kind);
  });

  it("recognises node:http's abort code as a timeout", () => {
    expect(classifyFetchError(withCode("The operation was aborted", "ABORT_ERR")).errorKind).toBe(
      "timeout"
    );
  });

  const fetchFailed = (code: string, message = "boom") =>
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error(message), { code }),
    });

  it.each([
    ["ENOTFOUND", "dns"],
    ["EAI_AGAIN", "dns"],
    ["CERT_HAS_EXPIRED", "tls"],
    ["DEPTH_ZERO_SELF_SIGNED_CERT", "tls"],
    ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "tls"],
    ["ECONNREFUSED", "fetch-error"],
    ["ECONNRESET", "fetch-error"],
    ["UND_ERR_SOCKET", "fetch-error"],
  ])("cause.code %s → %s", (code, kind) => {
    expect(classifyFetchError(fetchFailed(code)).errorKind).toBe(kind);
  });

  it("recognises an abort as a timeout", () => {
    const abort = Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
    expect(classifyFetchError(abort).errorKind).toBe("timeout");
  });

  it("keeps the cause's code in the message for anything else", () => {
    expect(classifyFetchError(fetchFailed("ECONNREFUSED", "connect ECONNREFUSED")).errorMessage).toContain(
      "ECONNREFUSED"
    );
  });

  it("copes with non-Error values", () => {
    expect(classifyFetchError("nope").errorKind).toBe("fetch-error");
    expect(classifyFetchError(null).errorKind).toBe("fetch-error");
  });
});
