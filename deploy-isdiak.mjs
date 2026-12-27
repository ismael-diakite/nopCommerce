// Donne l’image du commit au site, puis attend que le site réponde avec elle.
const { ISDIAK_API_KEY, ISDIAK_ORG, ISDIAK_PROJECT, ISDIAK_GROUP, ISDIAK_SITE, IMAGE_TAG } = process.env;
const address = `https://api.isdiak.cloud/hosting/v1/orgs/${ISDIAK_ORG}/projects/${ISDIAK_PROJECT}/resource-groups/${ISDIAK_GROUP}/webapps/${ISDIAK_SITE}`;

async function call(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: { "X-Api-Key": ISDIAK_API_KEY, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${response.status} ${answer.error?.code ?? ""}`);
  return answer.data;
}

// Cette première lecture ne change rien : une clé ou un nom faux s’arrête ici.
await call("GET", address);
const asked = await call("PUT", `${address}/image`, { tag: IMAGE_TAG });

const deadline = Date.now() + 15 * 60 * 1000;
let responds = false;
while (!responds && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  // Une relecture perdue n’est pas un échec : la suivante la remplace.
  const site = await call("GET", address).catch((error) => console.log(error.message));
  const change = site?.image_change;
  if (change?.requested !== asked.image_change.requested) continue;
  if (change.state === "rolled_back") throw new Error(`L’image n’a pas démarré, la précédente sert encore : ${change.reason}`);
  responds = change.state === "applied" && site.availability === "in_service";
  if (responds) console.log(`Le site répond : https://${site.domain}`);
}
if (!responds) throw new Error("Le site ne répond pas avec cette image après 15 minutes. Ouvrez sa fiche dans la console.");
