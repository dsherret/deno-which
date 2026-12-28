export interface Environment {
  /** Gets an environment variable. */
  env(key: string): string | undefined;
  /** Resolves the file info for the specified path following symlinks.
   *
   * On non-Windows systems, when `mode` is provided, files without any
   * execute permission bit set are skipped like in POSIX command search
   * (see {@link WhichOptions.requireExecutable}).
   */
  stat(filePath: string): Promise<StatInfo>;
  /** Synchronously resolves the file info for the specified path
   * following symlinks.
   */
  statSync(filePath: string): StatInfo;
  /** Resolves the file info for the specified path without following symlinks.
   *
   * On Windows, the library falls back to this when {@link Environment.stat}
   * throws with EACCES — needed to resolve Windows Store app execution aliases,
   * whose reparse points cause stat to fail with EACCES but lstat to succeed.
   * If the entry is itself a symlink, the library walks the chain via
   * {@link Environment.readLink} until it reaches a file (handles the case of
   * a user-created symlink pointing at a Store app alias).
   */
  lstat(filePath: string): Promise<{ isFile: boolean; isSymlink: boolean }>;
  /** Synchronous variant of {@link Environment.lstat}. */
  lstatSync(filePath: string): { isFile: boolean; isSymlink: boolean };
  /** Reads the literal target of a symlink. Used to walk symlink chains
   * when stat can't traverse them. */
  readLink(filePath: string): Promise<string>;
  /** Synchronous variant of {@link Environment.readLink}. */
  readLinkSync(filePath: string): string;
  /** Whether the current operating system is Windows. */
  isWindows: boolean;
  /** Optional method for requesting broader permissions for a folder
   * instead of asking for each file when the operating system requires
   * probing multiple files for an executable path.
   *
   * This is not the default, but is useful on Windows for example.
   */
  requestPermission?(folderPath: string): void;
}

/** File info returned by {@link Environment.stat}. */
export interface StatInfo {
  /** Whether the path is a regular file. */
  isFile: boolean;
  /** The file's permission bits. Used to check for execute permission on
   * non-Windows systems. When `null` or not provided, the execute
   * permission is not checked.
   */
  mode?: number | null;
}

/** Options for {@link which} and {@link whichSync}. */
export interface WhichOptions {
  /** Whether to skip files without any execute permission bit set on
   * non-Windows systems, like POSIX command search does.
   *
   * Set this to `false` to resolve files regardless of their execute
   * permission (e.g. when the caller runs scripts by reading their shebang).
   *
   * Ignored on Windows.
   *
   * @default {true}
   */
  requireExecutable?: boolean;
}

interface NodeProcess {
  env: Record<string, string | undefined>;
  platform: string;
  // deno-lint-ignore no-explicit-any
  getBuiltinModule(id: string): any;
}

// dnt-shim-ignore
// deno-lint-ignore no-explicit-any
const denoGlobal: any = (globalThis as any).Deno;
// read globalThis.process lazily; accessing it in Deno loads node:process
let nodeProcess: NodeProcess | undefined;
function getNodeProcess(): NodeProcess {
  return nodeProcess ??=
    (globalThis as unknown as { process: NodeProcess }).process;
}
// deno-lint-ignore no-explicit-any
let nodeFs: any | undefined;
// deno-lint-ignore no-explicit-any
function getNodeFs(): any {
  return nodeFs ??= getNodeProcess().getBuiltinModule("node:fs");
}
const NO_THROW_STAT_OPTIONS = { throwIfNoEntry: false };

/** Default implementation that interacts with the file system and process env vars. */
export class RealEnvironment implements Environment {
  env(key: string): string | undefined {
    if (denoGlobal?.env) {
      return denoGlobal.env.get(key);
    }
    return getNodeProcess().env[key];
  }

  async stat(path: string): Promise<StatInfo> {
    if (denoGlobal?.stat) {
      return await denoGlobal.stat(path);
    }
    const info = await getNodeFs().promises.stat(path);
    return { isFile: info.isFile(), mode: info.mode };
  }

  statSync(path: string): StatInfo {
    if (denoGlobal?.statSync) {
      return denoGlobal.statSync(path);
    }
    const info = getNodeFs().statSync(path);
    return { isFile: info.isFile(), mode: info.mode };
  }

  async lstat(
    path: string,
  ): Promise<{ isFile: boolean; isSymlink: boolean }> {
    if (denoGlobal?.lstat) {
      return await denoGlobal.lstat(path);
    }
    const info = await getNodeFs().promises.lstat(path);
    return { isFile: info.isFile(), isSymlink: info.isSymbolicLink() };
  }

  lstatSync(path: string): { isFile: boolean; isSymlink: boolean } {
    if (denoGlobal?.lstatSync) {
      return denoGlobal.lstatSync(path);
    }
    const info = getNodeFs().lstatSync(path);
    return { isFile: info.isFile(), isSymlink: info.isSymbolicLink() };
  }

  async readLink(path: string): Promise<string> {
    if (denoGlobal?.readLink) {
      return await denoGlobal.readLink(path);
    }
    return await getNodeFs().promises.readlink(path);
  }

  readLinkSync(path: string): string {
    if (denoGlobal?.readLinkSync) {
      return denoGlobal.readLinkSync(path);
    }
    return getNodeFs().readlinkSync(path);
  }

  get isWindows(): boolean {
    if (denoGlobal?.build?.os) {
      return denoGlobal.build.os === "windows";
    }
    return getNodeProcess().platform === "win32";
  }
}

const defaultEnvironment = new RealEnvironment();
const defaultStatSync = RealEnvironment.prototype.statSync;
const defaultLstatSync = RealEnvironment.prototype.lstatSync;

/** Finds the path to the specified command asynchronously.
 *
 * When the command contains a path separator (e.g. `./foo` or `/usr/bin/foo`),
 * PATH is not searched. The file is resolved relative to the caller's context
 * and, on Windows, PATHEXT extensions are tried if the literal path doesn't
 * exist (so `./foo` resolves to `./foo.exe`).
 *
 * On non-Windows systems, files without any execute permission bit set are
 * skipped unless {@link WhichOptions.requireExecutable} is `false`.
 */
export async function which(
  command: string,
  environment: Omit<Environment, "statSync" | "lstatSync" | "readLinkSync"> =
    defaultEnvironment,
  options?: WhichOptions,
): Promise<string | undefined> {
  const isWindows = environment.isWindows;
  if (isInvalidCommand(command, isWindows)) {
    return undefined;
  }
  const requireExecutable = options?.requireExecutable ?? true;
  if (commandHasPathSeparator(command, isWindows)) {
    if (await pathMatches(environment, command, isWindows, requireExecutable)) {
      return command;
    }
    const pathExts = getPathExts(command, environment, isWindows);
    if (pathExts == null) {
      return undefined;
    }
    for (const pathExt of pathExts) {
      const filePath = command + pathExt;
      if (
        await pathMatches(environment, filePath, isWindows, requireExecutable)
      ) {
        return filePath;
      }
    }
    return undefined;
  }

  const pathEnv = environment.env("PATH");
  if (!pathEnv) {
    return undefined;
  }

  const pathExts = getPathExts(command, environment, isWindows);
  for (const pathItem of iterPathDirs(pathEnv, isWindows)) {
    const basePath = pathItem + command;
    if (pathExts) {
      environment.requestPermission?.(pathItem);

      for (const pathExt of pathExts) {
        const filePath = basePath + pathExt;
        if (
          await pathMatches(environment, filePath, isWindows, requireExecutable)
        ) {
          return filePath;
        }
      }
    } else if (
      await pathMatches(environment, basePath, isWindows, requireExecutable)
    ) {
      return basePath;
    }
  }

  return undefined;
}

async function pathMatches(
  environment: Omit<Environment, "statSync" | "lstatSync" | "readLinkSync">,
  path: string,
  isWindows: boolean,
  requireExecutable: boolean,
): Promise<boolean> {
  try {
    const info = await environment.stat(path);
    return isMatchingFileInfo(
      info.isFile,
      info.mode,
      isWindows,
      requireExecutable,
    );
  } catch (statErr) {
    if (isRuntimePermissionError(statErr)) {
      throw statErr;
    }
    // on Windows, EACCES on stat is the signal for Store app execution
    // aliases and similar reparse points stat can't traverse — fall back
    // to lstat, and walk via readLink if the entry is itself a symlink
    if (isWindows && isEaccesError(statErr)) {
      return await followSymlinkChain(environment, path);
    }
    return false;
  }
}

async function followSymlinkChain(
  environment: Pick<Environment, "lstat" | "readLink">,
  path: string,
): Promise<boolean> {
  let current = path;
  let seen: Set<string> | undefined;
  for (let hops = 0; hops < 40; hops++) {
    let info;
    try {
      info = await environment.lstat(current);
    } catch (err) {
      if (isRuntimePermissionError(err)) {
        throw err;
      }
      return false;
    }
    if (info.isFile) return true;
    if (!info.isSymlink) return false;
    let target;
    try {
      target = await environment.readLink(current);
    } catch (err) {
      if (isRuntimePermissionError(err)) {
        throw err;
      }
      return false;
    }
    if (target.length === 0) {
      return false;
    }
    const next = resolveLinkTarget(current, target);
    const nextKey = next.toLowerCase();
    if (nextKey === current.toLowerCase()) {
      return false;
    }
    if (hops > 0) {
      seen ??= new Set([path.toLowerCase(), current.toLowerCase()]);
      if (seen.has(nextKey)) {
        return false;
      }
      seen.add(nextKey);
    }
    current = next;
  }
  return false;
}

/** Finds the path to the specified command synchronously.
 *
 * See {@link which} for the path-separator and execute permission handling
 * rules.
 */
export function whichSync(
  command: string,
  environment: Omit<Environment, "stat" | "lstat" | "readLink"> =
    defaultEnvironment,
  options?: WhichOptions,
): string | undefined {
  const isWindows = environment.isWindows;
  if (isInvalidCommand(command, isWindows)) {
    return undefined;
  }
  const requireExecutable = options?.requireExecutable ?? true;
  const useNodeFastStatSync = !denoGlobal?.statSync &&
    environment.statSync === defaultStatSync;
  if (commandHasPathSeparator(command, isWindows)) {
    if (
      pathMatchesSync(
        environment,
        command,
        isWindows,
        requireExecutable,
        useNodeFastStatSync,
      )
    ) {
      return command;
    }
    const pathExts = getPathExts(command, environment, isWindows);
    if (pathExts == null) {
      return undefined;
    }
    for (const pathExt of pathExts) {
      const filePath = command + pathExt;
      if (
        pathMatchesSync(
          environment,
          filePath,
          isWindows,
          requireExecutable,
          useNodeFastStatSync,
        )
      ) {
        return filePath;
      }
    }
    return undefined;
  }

  const pathEnv = environment.env("PATH");
  if (!pathEnv) {
    return undefined;
  }

  const pathExts = getPathExts(command, environment, isWindows);
  for (const pathItem of iterPathDirs(pathEnv, isWindows)) {
    const basePath = pathItem + command;
    if (pathExts) {
      environment.requestPermission?.(pathItem);

      for (const pathExt of pathExts) {
        const filePath = basePath + pathExt;
        if (
          pathMatchesSync(
            environment,
            filePath,
            isWindows,
            requireExecutable,
            useNodeFastStatSync,
          )
        ) {
          return filePath;
        }
      }
    } else if (
      pathMatchesSync(
        environment,
        basePath,
        isWindows,
        requireExecutable,
        useNodeFastStatSync,
      )
    ) {
      return basePath;
    }
  }

  return undefined;
}

function pathMatchesSync(
  environment: Omit<Environment, "stat" | "lstat" | "readLink">,
  path: string,
  isWindows: boolean,
  requireExecutable: boolean,
  useNodeFastStatSync: boolean,
): boolean {
  try {
    if (useNodeFastStatSync) {
      // avoid throwing and capturing a stack trace on every missing PATH entry
      const info = getNodeFs().statSync(path, NO_THROW_STAT_OPTIONS);
      if (info == null) {
        return false;
      }
      return isMatchingFileInfo(
        info.isFile(),
        info.mode,
        isWindows,
        requireExecutable,
      );
    }
    const info = environment.statSync(path);
    return isMatchingFileInfo(
      info.isFile,
      info.mode,
      isWindows,
      requireExecutable,
    );
  } catch (statErr) {
    if (isRuntimePermissionError(statErr)) {
      throw statErr;
    }
    // see comment in pathMatches
    if (isWindows && isEaccesError(statErr)) {
      return followSymlinkChainSync(environment, path);
    }
    return false;
  }
}

function followSymlinkChainSync(
  environment: Pick<Environment, "lstatSync" | "readLinkSync">,
  path: string,
): boolean {
  const useNodeFastLstatSync = !denoGlobal?.lstatSync &&
    environment.lstatSync === defaultLstatSync;
  let current = path;
  let seen: Set<string> | undefined;
  for (let hops = 0; hops < 40; hops++) {
    let isFile: boolean;
    let isSymlink: boolean;
    try {
      if (useNodeFastLstatSync) {
        const info = getNodeFs().lstatSync(current, NO_THROW_STAT_OPTIONS);
        if (info == null) {
          return false;
        }
        isFile = info.isFile();
        isSymlink = info.isSymbolicLink();
      } else {
        const info = environment.lstatSync(current);
        isFile = info.isFile;
        isSymlink = info.isSymlink;
      }
    } catch (err) {
      if (isRuntimePermissionError(err)) {
        throw err;
      }
      return false;
    }
    if (isFile) return true;
    if (!isSymlink) return false;
    let target;
    try {
      target = environment.readLinkSync(current);
    } catch (err) {
      if (isRuntimePermissionError(err)) {
        throw err;
      }
      return false;
    }
    if (target.length === 0) {
      return false;
    }
    const next = resolveLinkTarget(current, target);
    const nextKey = next.toLowerCase();
    if (nextKey === current.toLowerCase()) {
      return false;
    }
    if (hops > 0) {
      seen ??= new Set([path.toLowerCase(), current.toLowerCase()]);
      if (seen.has(nextKey)) {
        return false;
      }
      seen.add(nextKey);
    }
    current = next;
  }
  return false;
}

function isMatchingFileInfo(
  isFile: boolean,
  mode: number | null | undefined,
  isWindows: boolean,
  requireExecutable: boolean,
): boolean {
  if (!isFile) {
    return false;
  }
  // like POSIX command search, skip files without any execute bit set
  if (requireExecutable && !isWindows && mode != null) {
    return (mode & 0o111) !== 0;
  }
  return true;
}

function resolveLinkTarget(linkPath: string, target: string): string {
  // UNC, device/verbatim (\\?\, \\.\), NT (\??\), and drive-prefixed targets stand on their own
  if (
    hasDrivePrefix(target) ||
    target.startsWith("\\??\\") ||
    (target.length >= 2 &&
      isWindowsSeparator(target.charCodeAt(0)) &&
      isWindowsSeparator(target.charCodeAt(1)))
  ) {
    return target;
  }
  // root-relative target (\foo or /foo): inherit volume/share root from linkPath
  if (target.length > 0 && isWindowsSeparator(target.charCodeAt(0))) {
    const root = getWindowsRootPrefix(linkPath);
    if (root == null) {
      return target;
    }
    if (isVerbatimPrefix(root)) {
      return normalizeVerbatimPath(root, target);
    }
    return root + target;
  }
  const sepIdx = Math.max(
    linkPath.lastIndexOf("/"),
    linkPath.lastIndexOf("\\"),
  );
  const dir = sepIdx >= 0
    ? linkPath.slice(0, sepIdx + 1)
    : hasDrivePrefix(linkPath)
    ? linkPath.slice(0, 2)
    : "";
  const joined = dir + target;
  if (isVerbatimPrefix(linkPath)) {
    const root = getVerbatimRootPrefix(linkPath);
    if (root != null) {
      const tail = sepIdx >= root.length ? joined.slice(root.length) : target;
      return normalizeVerbatimPath(root, tail);
    }
  }
  return joined;
}

function isVerbatimPrefix(p: string): boolean {
  return p.startsWith("\\\\?\\") || p.startsWith("\\??\\");
}

function getWindowsRootPrefix(p: string): string | undefined {
  if (isVerbatimPrefix(p)) {
    return getVerbatimRootPrefix(p);
  }
  if (hasDrivePrefix(p)) {
    return p.slice(0, 2);
  }
  if (
    p.length >= 2 &&
    isWindowsSeparator(p.charCodeAt(0)) &&
    isWindowsSeparator(p.charCodeAt(1))
  ) {
    // \\.\UNC\server\share (or //./UNC/server/share)
    if (
      p.length >= 8 &&
      p.charCodeAt(2) === 46 /* . */ &&
      isWindowsSeparator(p.charCodeAt(3)) &&
      p.slice(4, 7).toLowerCase() === "unc" &&
      isWindowsSeparator(p.charCodeAt(7))
    ) {
      return getUncSharePrefix(p, 8);
    }
    return getUncSharePrefix(p, 2);
  }
  return undefined;
}

function getVerbatimRootPrefix(p: string): string | undefined {
  // \\?\UNC\server\share or \??\UNC\server\share
  if (
    p.length >= 8 &&
    p.slice(4, 7).toLowerCase() === "unc" &&
    isWindowsSeparator(p.charCodeAt(7))
  ) {
    return getUncSharePrefix(p, 8);
  }
  // \\?\C:, \??\C:, or \\?\Volume{...}
  let end = 4;
  while (end < p.length && !isWindowsSeparator(p.charCodeAt(end))) {
    end++;
  }
  return end > 4 ? p.slice(0, end) : undefined;
}

function getUncSharePrefix(p: string, startIndex: number): string | undefined {
  let i = startIndex;
  while (i < p.length && isWindowsSeparator(p.charCodeAt(i))) {
    i++;
  }
  const serverStart = i;
  while (i < p.length && !isWindowsSeparator(p.charCodeAt(i))) {
    i++;
  }
  if (i === serverStart) {
    return undefined;
  }
  while (i < p.length && isWindowsSeparator(p.charCodeAt(i))) {
    i++;
  }
  const shareStart = i;
  while (i < p.length && !isWindowsSeparator(p.charCodeAt(i))) {
    i++;
  }
  return i > shareStart ? p.slice(0, i) : undefined;
}

function normalizeVerbatimPath(root: string, tail: string): string {
  // Win32 disables "."/".." and "/" normalization on \\?\ verbatim paths
  const parts: string[] = [];
  for (const part of tail.split(/[/\\]+/)) {
    if (part.length === 0 || part === ".") {
      continue;
    }
    if (part === "..") {
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.length > 0 ? root + "\\" + parts.join("\\") : root + "\\";
}

function isEaccesError(err: unknown): boolean {
  return getErrorCode(err) === "EACCES";
}

function isRuntimePermissionError(err: unknown): boolean {
  const notCapableError = denoGlobal?.errors?.NotCapable;
  if (notCapableError != null && err instanceof notCapableError) {
    return true;
  }
  // Node.js --permission sandbox denials use ERR_ACCESS_DENIED
  return getErrorCode(err) === "ERR_ACCESS_DENIED";
}

function getErrorCode(err: unknown): unknown {
  return err != null && typeof err === "object" && "code" in err
    ? (err as { code?: unknown }).code
    : undefined;
}

const DEFAULT_WINDOWS_PATH_EXTS: readonly string[] = [
  ".EXE",
  ".CMD",
  ".BAT",
  ".COM",
];
const DEFAULT_WINDOWS_PATH_EXTS_LOWER: readonly string[] = [
  ".exe",
  ".cmd",
  ".bat",
  ".com",
];

function getPathExts(
  command: string,
  environment: Pick<Environment, "env">,
  isWindows: boolean,
): readonly string[] | undefined {
  if (!isWindows) {
    return undefined;
  }

  const pathExtText = environment.env("PATHEXT");
  let pathExts = pathExtText != null
    ? splitPathExt(pathExtText)
    : DEFAULT_WINDOWS_PATH_EXTS;
  if (pathExts.length === 0) {
    pathExts = DEFAULT_WINDOWS_PATH_EXTS;
  }
  const lowerCaseCommand = command.toLowerCase();

  if (pathExts === DEFAULT_WINDOWS_PATH_EXTS) {
    for (const lowerExt of DEFAULT_WINDOWS_PATH_EXTS_LOWER) {
      // Do not use the pathExts if someone has provided a command
      // that ends with the extension of an executable extension
      if (lowerCaseCommand.endsWith(lowerExt)) {
        return undefined;
      }
    }
    return pathExts;
  }

  let seen: Set<string> | undefined;
  let deduped: string[] | undefined;
  for (let i = 0; i < pathExts.length; i++) {
    const pathExt = pathExts[i];
    const lowerExt = pathExt.toLowerCase();
    // Do not use the pathExts if someone has provided a command
    // that ends with the extension of an executable extension
    if (lowerCaseCommand.endsWith(lowerExt)) {
      return undefined;
    }
    if (pathExts.length > 1) {
      seen ??= new Set<string>();
      if (seen.has(lowerExt)) {
        deduped ??= pathExts.slice(0, i);
        continue;
      }
      seen.add(lowerExt);
      if (deduped != null) {
        deduped.push(pathExt);
      }
    }
  }

  return deduped ?? pathExts;
}

function isInvalidCommand(command: string, isWindows: boolean): boolean {
  const len = command.length;
  if (len === 0) {
    return true;
  }
  const lastChar = command.charCodeAt(len - 1);
  if (
    lastChar === 47 /* / */ ||
    (isWindows && lastChar === 92 /* \ */) ||
    (isWindows && len === 2 && hasDrivePrefix(command))
  ) {
    return true;
  }
  // directory entries "." and ".." can never resolve to an executable file
  if (lastChar === 46 /* . */) {
    if (len === 1 || isSegmentBoundary(command, len - 1, isWindows)) {
      return true;
    }
    if (
      command.charCodeAt(len - 2) === 46 &&
      (len === 2 || isSegmentBoundary(command, len - 2, isWindows))
    ) {
      return true;
    }
  }
  return false;
}

function isSegmentBoundary(
  path: string,
  index: number,
  isWindows: boolean,
): boolean {
  const prev = path.charCodeAt(index - 1);
  return prev === 47 /* / */ ||
    (isWindows && prev === 92 /* \ */) ||
    (isWindows && index === 2 && hasDrivePrefix(path));
}

function hasDrivePrefix(path: string): boolean {
  if (path.length < 2 || path.charCodeAt(1) !== 58 /* : */) {
    return false;
  }
  const c = path.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function commandHasPathSeparator(command: string, isWindows: boolean): boolean {
  return command.includes("/") || (isWindows && command.includes("\\"));
}

function* iterPathDirs(
  value: string,
  isWindows: boolean,
): Generator<string, void, undefined> {
  const pathSeparator = isWindows ? "\\" : "/";
  let first: string | undefined;
  let seen: Set<string> | undefined;

  if (!isWindows || !value.includes('"')) {
    const envValueSeparator = isWindows ? ";" : ":";
    let start = 0;
    while (start < value.length) {
      let end = value.indexOf(envValueSeparator, start);
      if (end === -1) {
        end = value.length;
      }
      const item = value.slice(start, end).trim();
      start = end + 1;
      if (item.length === 0) {
        continue;
      }
      const normalized = normalizeDir(item, pathSeparator);
      if (first === undefined) {
        first = normalized;
        yield normalized;
      } else if (seen === undefined) {
        if (normalized !== first) {
          seen = new Set([first, normalized]);
          yield normalized;
        }
      } else if (!seen.has(normalized)) {
        seen.add(normalized);
        yield normalized;
      }
    }
    return;
  }

  // Windows PATH entries may be double-quoted (including embedded semicolons)
  let current = "";
  let sliceStart = 0;
  let inQuotes = false;
  for (let i = 0; i <= value.length; i++) {
    const isEnd = i === value.length;
    const code = isEnd ? 0 : value.charCodeAt(i);
    if (!isEnd && code === 34 /* " */) {
      current += value.slice(sliceStart, i);
      sliceStart = i + 1;
      inQuotes = !inQuotes;
    } else if (isEnd || (code === 59 /* ; */ && !inQuotes)) {
      const item = (current + value.slice(sliceStart, i)).trim();
      current = "";
      sliceStart = i + 1;
      if (item.length === 0) {
        continue;
      }
      const normalized = normalizeDir(item, pathSeparator);
      if (first === undefined) {
        first = normalized;
        yield normalized;
      } else if (seen === undefined) {
        if (normalized !== first) {
          seen = new Set([first, normalized]);
          yield normalized;
        }
      } else if (!seen.has(normalized)) {
        seen.add(normalized);
        yield normalized;
      }
    }
  }
}

function splitPathExt(value: string): string[] {
  const items: string[] = [];
  let start = 0;
  while (start < value.length) {
    let end = value.indexOf(";", start);
    if (end === -1) {
      end = value.length;
    }
    const item = value.slice(start, end).trim();
    if (item.length > 0) {
      items.push(item);
    }
    start = end + 1;
  }
  return items;
}

function normalizeDir(dirPath: string, pathSeparator: string) {
  if (
    pathSeparator === "\\" &&
    (dirPath.includes("/") || dirPath.startsWith("\\\\\\"))
  ) {
    dirPath = normalizeWindowsSeparators(dirPath);
  }
  if (!dirPath.endsWith(pathSeparator)) {
    dirPath += pathSeparator;
  }
  return dirPath;
}

function normalizeWindowsSeparators(dirPath: string) {
  // preserve a UNC root's leading "\\" while collapsing all other repeated separators
  const isUncRoot = dirPath.length >= 2 &&
    isWindowsSeparator(dirPath.charCodeAt(0)) &&
    isWindowsSeparator(dirPath.charCodeAt(1));
  const normalized = dirPath.replace(/[/\\]+/g, "\\");
  return isUncRoot ? "\\" + normalized : normalized;
}

function isWindowsSeparator(code: number): boolean {
  return code === 47 /* / */ || code === 92 /* \ */;
}
