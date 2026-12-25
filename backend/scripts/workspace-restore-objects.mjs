import { createHash } from "node:crypto";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { RestorePreflightError } from "./workspace-restore-manifest.mjs";

function objectStore(label) {
  const prefix = "RESTORE_" + label.toUpperCase() + "_S3_";
  const bucket = process.env[prefix + "BUCKET"];
  const address = process.env[prefix + "ENDPOINT"];
  let endpoint;
  if (!bucket)
    throw new RestorePreflightError(
      prefix + "BUCKET must name a storage copy.",
    );
  if (address) {
    try {
      const url = new URL(address);
      const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(
        url.hostname,
      );
      if (
        (url.protocol !== "https:" &&
          !(url.protocol === "http:" && loopback)) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw new Error("Invalid endpoint");
      endpoint = url.href;
    } catch {
      throw new RestorePreflightError(
        prefix + "ENDPOINT must be an HTTPS or loopback HTTP endpoint.",
      );
    }
  }
  return { bucket, endpoint };
}

async function checkObject(client, bucket, object) {
  let response;
  try {
    response = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: object.key }),
      { abortSignal: AbortSignal.timeout(15000) },
    );
    if (!response.Body) return "unavailable";
    if (
      response.ContentLength !== undefined &&
      response.ContentLength !== object.size
    )
      return "corrupt";

    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of response.Body) {
      size += chunk.length;
      if (size > object.size) return "corrupt";
      hash.update(chunk);
    }
    return size === object.size && hash.digest("hex") === object.digest
      ? "verified"
      : "corrupt";
  } catch (error) {
    return error?.name === "NoSuchKey" ||
      (error?.$metadata?.httpStatusCode === 404 &&
        error?.name !== "NoSuchBucket")
      ? "missing"
      : "unavailable";
  } finally {
    response?.Body?.destroy?.();
  }
}

async function verifyStore({ bucket, endpoint }, objects) {
  const client = new S3Client(
    endpoint ? { endpoint, forcePathStyle: true } : {},
  );
  const counts = {
    published: 0,
    trashed: 0,
    pending: 0,
    purging: 0,
    verified: 0,
    missing: 0,
    corrupt: 0,
    unavailable: 0,
  };
  try {
    for (const object of objects) {
      if (object.purging) {
        counts.purging++;
      } else if (!object.ready) {
        counts.pending++;
      } else {
        counts[object.trashed ? "trashed" : "published"]++;
        counts[await checkObject(client, bucket, object)]++;
      }
    }
    return counts;
  } finally {
    client.destroy();
  }
}

export async function verifyWorkspaceObjects(
  firstObjects,
  secondObjects,
  [firstLabel, secondLabel] = ["snapshot", "current"],
) {
  const firstStore = objectStore(firstLabel);
  const secondStore = objectStore(secondLabel);
  if (
    firstStore.bucket === secondStore.bucket &&
    firstStore.endpoint === secondStore.endpoint
  )
    throw new RestorePreflightError("Use two distinct object storage copies.");

  const [firstCounts, secondCounts] = await Promise.all([
    verifyStore(firstStore, firstObjects),
    verifyStore(secondStore, secondObjects),
  ]);
  const valid = [firstCounts, secondCounts].every(
    ({ missing, corrupt, unavailable }) => !missing && !corrupt && !unavailable,
  );
  return { valid, [firstLabel]: firstCounts, [secondLabel]: secondCounts };
}
