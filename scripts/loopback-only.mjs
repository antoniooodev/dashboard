import dgram from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

/**
 * Keeps a local service on this computer. Loaded with `--import` before the
 * service, so a dependency cannot send anything out either, by mistake or not.
 */
const local = (host) =>
  host === undefined ||
  host === "localhost" ||
  host === "::1" ||
  (net.isIPv4(host) && host.startsWith("127."));
const refused = (host) =>
  Object.assign(new Error(`Forma stays on this computer: ${host} refused.`), {
    code: "EACCES",
  });

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...values) {
  // Node passes its own calls as one list: the options, then the callback.
  const first = Array.isArray(values[0]) ? values[0][0] : values[0];
  const options =
    first !== null && typeof first === "object"
      ? first
      : typeof first === "string" && Number.isNaN(Number(first))
        ? { path: first }
        : { host: typeof values[1] === "string" ? values[1] : undefined };
  if (options.path || local(options.host)) return connect.apply(this, values);
  process.nextTick(() => this.destroy(refused(options.host)));
  return this;
};

const lookup = dns.lookup;
dns.lookup = (host, options, done = options) =>
  local(host)
    ? lookup(host, options, done)
    : process.nextTick(done, refused(host));
dns.promises.lookup = async (host, options) => {
  if (!local(host)) throw refused(host);
  return new Promise((resolve, reject) =>
    lookup(host, options ?? {}, (error, address, family) =>
      error
        ? reject(error)
        : resolve(options?.all ? address : { address, family }),
    ),
  );
};
// The other questions about names go straight to a server on the network.
const asks = (name) => /^(resolve|reverse)/.test(name);
for (const api of [
  dns,
  dns.Resolver.prototype,
  dns.promises,
  dns.promises.Resolver.prototype,
])
  for (const name of Object.getOwnPropertyNames(api).filter(asks))
    api[name] = (host, ...rest) => {
      const done = rest.at(-1);
      if (typeof done !== "function") return Promise.reject(refused(host));
      process.nextTick(done, refused(host));
    };
for (const name of ["connect", "send"])
  dgram.Socket.prototype[name] = () => {
    throw refused("a datagram");
  };
// Modules that import the functions by name receive these too.
syncBuiltinESMExports();
