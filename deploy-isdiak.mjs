// Creates the site the first time, gives it the image of this commit afterwards, then checks that this commit answers.
const { ISDIAK_API_KEY, ISDIAK_ORG, ISDIAK_PROJECT, ISDIAK_GROUP, SITE, REPOSITORY, IMAGE_TAG, DATABASE = "none", CPU = "250", RAM = "250", COMMIT_PATH = "/" } = process.env;
const sites = `https://api.isdiak.cloud/hosting/v1/orgs/${ISDIAK_ORG}/projects/${ISDIAK_PROJECT}/resource-groups/${ISDIAK_GROUP}/webapps`;
const seconds = (since) => ((Date.now() - since) / 1000).toFixed(1);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(method, url, body) {
  const response = await fetch(url, { method, headers: { "X-Api-Key": ISDIAK_API_KEY, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const answer = await response.json().catch(() => ({}));
  return { status: response.status, data: answer.data, error: answer.error };
}
const refused = (what, { status, error }) => new Error(`${what}: ${status} ${error?.code ?? ""} ${error?.message ?? ""} ${JSON.stringify(error?.details ?? {})}`);

const start = Date.now();
const found = await call("GET", `${sites}/${SITE}`);
if (found.status === 404) {
  const grid = (await (await fetch("https://api.isdiak.cloud/billing/v1/public/hosting-price-grid")).json()).data;
  const plan = grid.plan_versions.filter((version) => version.plan === "shared" && new Date(version.effective_from) <= new Date()).at(-1);
  const steps = Object.fromEntries(plan.features.map((feature) => [feature.id, feature.steps_milli_units]));
  const quantities = { cpu: Number(CPU), ram: Number(RAM), disk: steps.disk[0], db: DATABASE === "none" ? 0 : steps.db.find((step) => step > 0) };
  const created = await call("POST", sites, {
    slug: SITE, stack: "image", source: { kind: "registre", repository: REPOSITORY, tag: IMAGE_TAG }, port: 8080, instances: 1, database: DATABASE,
    pricing: { plan: "shared", price_grid_version: plan.version, quantities_milli_units: quantities, instances: 1 },
  });
  if (created.status !== 201) throw refused("creation", created);
  console.log(`created in ${seconds(start)} s`, JSON.stringify(quantities));
} else if (found.status === 200) {
  const asked = await call("PUT", `${sites}/${SITE}/image`, { tag: IMAGE_TAG });
  if (asked.status >= 300) throw refused("change of image", asked);
  console.log(`change of image accepted in ${seconds(start)} s`);
} else throw refused("reading the site", found);

let seen = "";
while (Date.now() - start < 15 * 60 * 1000) {
  await wait(3000);
  const { data: site } = await call("GET", `${sites}/${SITE}`);
  if (!site) continue;
  const now = [site.status, site.availability, site.image_change?.state, site.start_error].filter(Boolean).join(" ");
  if (now !== seen) console.log(`${seconds(start)} s: ${(seen = now)}`);
  if (site.image_change?.state === "rolled_back" && site.image_change.requested?.includes?.(IMAGE_TAG)) throw new Error(`the image did not start, the previous one still answers: ${site.image_change.reason}`);
  if (!site.domain) continue;
  const page = await fetch(`https://${site.domain}${COMMIT_PATH}`, { redirect: "follow" }).catch(() => null);
  if (page?.ok && (page.headers.get("x-commit") === IMAGE_TAG || (await page.text()).includes(IMAGE_TAG))) {
    console.log(`https://${site.domain} answers with this commit after ${seconds(start)} s`);
    process.exit(0);
  }
}
throw new Error("this commit does not answer after 15 minutes");
