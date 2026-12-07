// Android app: the Java side starts this script in the embedded Node runtime
// (nodejs-mobile) with REPRONOTE_DATA_DIR, PORT, REPRONOTE_ACCESS_TOKEN and
// the bridge port/token in the environment, then shows the UI in a WebView.
process.env.REPRONOTE_PLATFORM = "android";
process.env.REPRONOTE_ABI ??= process.arch;
import { setBrowserDriver } from "../core/browser-driver.ts";
import { androidDriver, control } from "./android-driver.ts";
import { setSystemNotifier } from "../notify/notifications.ts";

setBrowserDriver(androidDriver);
// New grades, homework…: Android notifications, posted by the Java side.
setSystemNotifier((e) => void control.send({ cmd: "notify", title: e.title, body: e.body }).catch(() => {}));

// Updates: Node downloads and checks the APK, Android installs it (PackageInstaller,
// see Updater.java). The app's files and data are kept: same signing key.
const { setUpdateInstaller } = await import("../core/updates.ts");
setUpdateInstaller({
  unsupported: () => null,
  async install(file) {
    await control.send({ cmd: "installApk", path: file });
  },
});

// A startup error must reach logcat: Node's output goes through a pipe that a
// native thread copies to logcat, and if Node exits at once the app process
// dies before the message is copied (the CI smoke test then saw nothing at all).
// So print it, give the copy thread time, then exit.
async function fatal(error: unknown): Promise<never> {
  console.error("[android] startup failed:", error instanceof Error ? error.stack : error);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  process.exit(1);
}
process.on("uncaughtException", (error) => void fatal(error));

try {
  const { startServer } = await import("../server.ts");
  await startServer({ port: Number(process.env.PORT ?? 4173), host: "127.0.0.1" });
} catch (error) {
  await fatal(error);
}
