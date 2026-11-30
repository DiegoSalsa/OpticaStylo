import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const [mode = "all", id] = process.argv.slice(2);
const unitFiles = {
  "UNI-01": "rut", "UNI-02": "appointment-validation", "UNI-03": "availability-engine",
  "UNI-04": "password", "UNI-05": "rut", "UNI-06": "rut",
};
const allowedId = { unit: /^UNI-0[1-6]$/, integration: /^INT-0[1-6]$/, e2e: /^E2E-0[1-4]$/ };
if (!["unit", "integration", "e2e", "ui", "all", "server"].includes(mode)
  || process.argv.length > 4 || (id && !allowedId[mode]?.test(id))) {
  throw new Error("Usa unit, integration o e2e con un ID opcional de ese grupo, o ui/all/server sin ID.");
}

// Los procesos hijos reciben solo variables del sistema y valores sintéticos.
const osVariables = new Set([
  "path", "systemroot", "windir", "comspec", "pathext", "temp", "tmp", "tmpdir",
  "userprofile", "home", "homedrive", "homepath", "appdata", "localappdata", "programfiles",
  "programfiles(x86)", "programdata", "lang", "lc_all", "playwright_browsers_path",
  "display", "wayland_display", "xdg_runtime_dir", "xauthority",
]);
const osEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => osVariables.has(key.toLowerCase())));
const output = path.join(root, "tmp", "evaluation-revision-2");
const runtimePath = path.join(output, "runtime.json");
const serverLock = path.join(output, "server.lock");
const testLock = path.join(output, "tests.lock");
const node = process.execPath;
const runId = randomBytes(8).toString("hex");
const postgresContainer = `opticastylo-pruebas-${runId}`;
let postgresStarted = false;
let server;
let active;
let stopRequested = false;
let ownsServer = false;
let ownsTests = false;
let runtime;
const isolatedFileVariables = {};

function localPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Puerto local de evaluación inválido.");
  return port;
}

function environment({ schema, pgPort, appPort, password }) {
  return {
    ...osEnv, ...isolatedFileVariables, NODE_ENV: "production", __NEXT_PROCESSED_ENV: "true",
    DATABASE_URL: `postgresql://stylo_test:${password}@127.0.0.1:${pgPort}/opticastylo_evaluation?schema=${schema}`,
    STORE_E2E_SCHEMA: schema, EVALUATION_PG_PORT: String(pgPort),
    EVALUATION_HTTP_URL: `http://127.0.0.1:${appPort}`, STORE_INCLUDE_TEST_DATA: "true",
    OPTICASTYLO_BUILD_DIR: "tmp/evaluation-revision-2/build", NEXT_TELEMETRY_DISABLED: "1",
    APP_TIME_ZONE: "America/Santiago", EMAIL_MODE: "disabled", OPENAI_PRESCRIPTION_READER_ENABLED: "false",
    MERCADO_PAGO_ACCESS_TOKEN: "", MERCADO_PAGO_PRODUCTION_ENABLED: "false",
    CHILEXPRESS_MODE: "disabled",
    DEPLOYMENT_ENVIRONMENT: "university", UNIVERSITY_INSECURE_HTTP_ALLOWED: "true",
  };
}

async function acquire(lock) {
  const handle = await open(lock, "wx").catch((error) => {
    if (error.code === "EEXIST") throw new Error(`Ya hay una sesión usando ${path.basename(lock)}.`);
    throw error;
  });
  await handle.close();
}

async function run(command, args, { env = osEnv, quiet = false, check = true } = {}) {
  const child = spawn(command, args, { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  active = child;
  let captured = "";
  child.stdout.on("data", (chunk) => { captured += chunk; if (!quiet) process.stdout.write(chunk); });
  child.stderr.on("data", (chunk) => { if (!quiet) process.stderr.write(chunk); });
  try {
    const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
    if (check && code !== 0) throw new Error(`${path.basename(command)} ${args[0]} terminó con código ${code}.`);
    return { code, captured };
  } finally { active = undefined; }
}

function assertFreePort(port) {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", () => reject(new Error(`El puerto local ${port} está ocupado.`)));
    listener.listen(port, "127.0.0.1", () => listener.close(resolve));
  });
}

async function readRuntime() {
  return JSON.parse(await readFile(runtimePath, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "null";
    throw error;
  }));
}

function validateRuntime(state) {
  if (!/^stylo_e2e_[a-f0-9]{16}$/.test(state.schema) || !/^[a-f0-9]{48}$/.test(state.password)
    || localPort(state.appPort) === localPort(state.pgPort)) {
    throw new Error("La sesión de evaluación tiene parámetros inválidos.");
  }
}

async function verifyDatabase(state) {
  validateRuntime(state);
  await run(node, ["--input-type=module", "-e", 'import { connectEvaluationDatabase } from "./scripts/evaluation-support/evaluation-data.js"; await (await connectEvaluationDatabase()).$disconnect();'], {
    env: environment(state),
  });
  console.log(`PostgreSQL de evaluación verificado en 127.0.0.1:${state.pgPort}/opticastylo_evaluation (${state.schema}).`);
}

async function startServer() {
  await acquire(serverLock);
  ownsServer = true;
  const { captured: endpoint } = await run("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { quiet: true });
  if (!/^(npipe|unix):\/\//.test(endpoint.trim())) throw new Error("La evaluación requiere un motor Docker local.");
  const appPort = localPort(process.env.EVALUATION_APP_PORT ?? 3117);
  await assertFreePort(appPort);
  const password = randomBytes(24).toString("hex");
  await run("docker", ["run", "--rm", "--detach", "--name", postgresContainer, "--publish", "127.0.0.1::5432",
    "--env", "POSTGRES_DB=opticastylo_evaluation", "--env", "POSTGRES_USER=stylo_test",
    "--env", "POSTGRES_PASSWORD", "postgres:18-bookworm"], {
    env: { ...osEnv, POSTGRES_PASSWORD: password }, quiet: true,
  });
  postgresStarted = true;
  const { captured: address } = await run("docker", ["port", postgresContainer, "5432/tcp"], { quiet: true });
  const pgPort = localPort(/^127\.0\.0\.1:(\d+)$/.exec(address.trim())?.[1]);
  const state = { schema: `stylo_e2e_${runId}`, pgPort, appPort, password };
  validateRuntime(state);
  const postgresDeadline = Date.now() + 60_000;
  while (true) {
    const { code } = await run("docker", ["exec", postgresContainer, "pg_isready", "-h", "127.0.0.1",
      "-U", "stylo_test", "-d", "opticastylo_evaluation"], { quiet: true, check: false });
    if (code === 0) break;
    if (stopRequested || Date.now() >= postgresDeadline) throw new Error("PostgreSQL de pruebas no quedó listo.");
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  const env = environment(state);
  await run(node, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env });
  await verifyDatabase(state);
  await run(node, ["scripts/seed-evaluation.mjs"], { env });
  await run(node, ["node_modules/next/dist/bin/next", "build"], { env });
  server = spawn(node, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(state.appPort)], {
    cwd: root, env, windowsHide: true, stdio: "inherit",
  });
  let serverError;
  server.on("error", (error) => { serverError = error; });
  const deadline = Date.now() + 120_000;
  let healthError;
  while (Date.now() < deadline && !stopRequested) {
    if (serverError || server.exitCode !== null) throw serverError ?? new Error("Next.js terminó durante el arranque.");
    const ready = await fetch(`${env.EVALUATION_HTTP_URL}/api/health`, {
      redirect: "error", signal: AbortSignal.timeout(15_000),
    }).then(async (response) => {
      if (!response.ok) throw new Error(`/api/health respondió ${response.status}.`);
      return (await response.json()).data?.database === "ok";
    }).catch((error) => { healthError = error; return false; });
    if (ready && !stopRequested) {
      await writeFile(runtimePath, JSON.stringify(state), { mode: 0o600 });
      runtime = state;
      console.log(`Servidor de evaluación listo en ${env.EVALUATION_HTTP_URL}.`);
      return state;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`El servidor de evaluación no respondió a la comprobación local de salud. ${healthError?.message ?? ""}`);
}

async function runSuite(suite, state) {
  const target = id ? 1 : { unit: 6, integration: 6, e2e: 4 }[suite];
  const filter = id ? ["--test-name-pattern", `^${id} `] : [];
  let result;
  let passed;
  let discovered;
  if (suite === "e2e") {
    await verifyDatabase(state);
    const reportName = id ? `${id}-results.json` : "e2e-results.json";
    const reportPath = path.join(output, reportName);
    await rm(reportPath, { force: true });
    result = await run(node, ["node_modules/playwright/cli.js", "test", "--config", "playwright.evaluation.config.mjs",
      ...(id ? ["--grep", `\\b${id} `] : [])], {
      env: { ...environment(state), EVALUATION_E2E_REPORT: path.join(output, reportName) }, check: false,
    });
    const report = await readFile(reportPath, "utf8").then(JSON.parse).catch(() => null);
    await rm(reportPath, { force: true });
    passed = report?.stats.expected ?? 0;
    discovered = passed + (report?.stats.unexpected ?? 0) + (report?.stats.skipped ?? 0) + (report?.stats.flaky ?? 0);
  } else {
    const files = suite === "unit" ? [...new Set(id ? [unitFiles[id]] : Object.values(unitFiles))]
      .map((file) => `tests/unit/${file}.test.js`) : ["tests/integration/evaluation.test.js"];
    if (suite === "integration") await verifyDatabase(state);
    result = await run(node, ["--test", "--test-reporter=tap", ...filter, ...files], {
      env: { ...(state ? environment(state) : osEnv), NODE_ENV: "test" }, check: false,
    });
    passed = Number(/^# pass (\d+)\r?$/m.exec(result.captured)?.[1] ?? 0);
    discovered = Number(/^# tests (\d+)\r?$/m.exec(result.captured)?.[1] ?? 0);
  }
  const success = result.code === 0 && passed === target && discovered === target;
  const label = { unit: "UNITARIAS:", integration: "INTEGRACIÓN:", e2e: "E2E:" }[suite];
  return { line: `${label.padEnd(16)} ${passed}/${target} ${success ? "PASS" : `FAIL (${discovered} ejecutadas)`}`, passed, success };
}

async function stop() {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await exited;
  }
  if (postgresStarted) {
    await run("docker", ["stop", postgresContainer], { quiet: true });
  }
  if (ownsServer && runtime) await rm(runtimePath, { force: true });
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  stopRequested = true;
  process.exitCode = 130;
  active?.kill();
  server?.kill();
});

try {
  if (mode !== "unit") {
    await mkdir(output, { recursive: true });
    // Evitar que Next.js o Prisma incorporen configuración local del checkout al entorno de evaluación.
    for (const file of [".env", ".env.local", ".env.production", ".env.production.local", "prisma/.env"]) {
      const contents = await readFile(path.join(root, file), "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      for (const [, key] of contents.matchAll(/^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*(?:=|:[ \t]+)/gm)) {
        if (!key.startsWith("__NEXT_")) isolatedFileVariables[key] = "";
      }
    }
    // Las variables del sistema se conservan aunque un archivo local las mencione.
    for (const key of Object.keys(osEnv)) delete isolatedFileVariables[key];
    if (mode !== "server") {
      await acquire(testLock);
      ownsTests = true;
    }
  }
  const results = [];
  if (mode === "unit" || mode === "all") results.push(await runSuite("unit"));
  if (mode !== "unit") {
    const state = (["integration", "e2e", "ui"].includes(mode) && await readRuntime()) || await startServer();
    if (mode === "server") {
      console.log("Usa una segunda terminal para ejecutar casos. Ctrl+C detiene el entorno.");
      if (!stopRequested) await new Promise((resolve) => server.once("exit", resolve));
      if (!stopRequested) throw new Error("Next.js terminó inesperadamente.");
    }
    if (mode === "ui") {
      await verifyDatabase(state);
      console.log("Abriendo Playwright UI. Usa ▶ para ejecutar una prueba o las cuatro.");
      await run(node, ["node_modules/playwright/cli.js", "test", "--config", "playwright.evaluation.config.mjs", "--ui", "--headed"], {
        env: { ...environment(state), EVALUATION_E2E_REPORT: path.join(output, "e2e-ui-results.json") },
      });
    }
    for (const suite of ["integration", "e2e"].filter((group) => mode === "all" || mode === group)) {
      if (stopRequested) break;
      results.push(await runSuite(suite, state));
    }
  }
  const success = results.every((result) => result.success);
  for (const result of results) console.log(result.line);
  if (mode === "all") console.log(`\nTOTAL:           ${results.reduce((sum, result) => sum + result.passed, 0)}/16 ${success && results.length === 3 ? "PASS" : "FAIL"}`);
  if (!success && !stopRequested) process.exitCode = 1;
} catch (error) {
  if (!stopRequested) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  try { await stop(); }
  finally {
    if (ownsTests) await rm(testLock, { force: true });
    if (ownsServer) await rm(serverLock, { force: true });
  }
}
