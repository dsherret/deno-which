import { test } from "node:test";
import { equal, rejects, throws } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  type Environment,
  RealEnvironment,
  which,
  type WhichOptions,
  whichSync,
} from "./mod.ts";

const isWindows = process.platform === "win32";
const expectedCurlLocation = getLocation("curl");

test("should get path", async () => {
  await runTest(async (which) => {
    const result = await which("curl");
    checkMatches(result, expectedCurlLocation);
  });
});

test("should return undefined for non-existent path", async () => {
  await runTest(async (which) => {
    const result = await which("asdfasdfasdfasdfasdf");
    checkMatches(result, undefined);
  });
});

test(
  "should get path when using exe on windows",
  { skip: !isWindows },
  async () => {
    await runTest(async (which) => {
      const result = await which("curl.exe");
      checkMatches(result, expectedCurlLocation);
    });
  },
);

test("should get exe on windows when file exists with no extension", {
  skip: !isWindows,
}, async () => {
  await withTempDir(async (tempPath) => {
    const originalPath = process.env.PATH!;
    try {
      const curlWithExePath = tempPath + "\\curl.exe";
      fs.copyFileSync(expectedCurlLocation, curlWithExePath);
      fs.copyFileSync(expectedCurlLocation, tempPath + "\\curl");
      process.env.PATH = tempPath + ";" + originalPath;
      equal(
        (await which("curl"))?.toLowerCase(),
        curlWithExePath.toLowerCase(),
      );
      equal(
        whichSync("curl")?.toLowerCase(),
        curlWithExePath.toLowerCase(),
      );
    } finally {
      process.env.PATH = originalPath;
    }
  });
});

test("should get existent path when providing a custom system", async () => {
  await runTest(async (which) => {
    const environment: Environment = {
      env(key) {
        if (key === "PATH") {
          return "C:\\test\\home;C:\\other";
        } else if (key === "PATHEXT") {
          return ".BAT;.EXE";
        } else {
          return undefined;
        }
      },
      stat(p) {
        p = p.replace(/\//g, "\\");
        if (p === "C:\\test\\home\\asdfasdfasdfasdfasdf.EXE") {
          return Promise.resolve({ isFile: true });
        } else {
          return Promise.reject(new Error("Not found."));
        }
      },
      statSync(p) {
        p = p.replace(/\//g, "\\");
        if (p === "C:\\test\\home\\asdfasdfasdfasdfasdf.EXE") {
          return { isFile: true };
        } else {
          throw new Error("Not found.");
        }
      },
      lstat(p) {
        p = p.replace(/\//g, "\\");
        if (p === "C:\\test\\home\\asdfasdfasdfasdfasdf.EXE") {
          return Promise.resolve({ isFile: true, isSymlink: false });
        } else {
          return Promise.reject(new Error("Not found."));
        }
      },
      lstatSync(p) {
        p = p.replace(/\//g, "\\");
        if (p === "C:\\test\\home\\asdfasdfasdfasdfasdf.EXE") {
          return { isFile: true, isSymlink: false };
        } else {
          throw new Error("Not found.");
        }
      },
      readLink() {
        return Promise.reject(new Error("not a symlink"));
      },
      readLinkSync() {
        throw new Error("not a symlink");
      },
      isWindows: true,
    };
    let result = await which("asdfasdfasdfasdfasdf", environment);
    result = result?.replace(/\//g, "\\");
    equal(result, "C:\\test\\home\\asdfasdfasdfasdfasdf.EXE");
  });
});

test(
  "should resolve a path-like command with .exe on windows",
  { skip: !isWindows },
  async () => {
    await withTempDir(async (tempPath) => {
      const exePath = path.join(tempPath, "my-custom-binary.exe");
      fs.copyFileSync(expectedCurlLocation, exePath);
      const relativePath = "./my-custom-binary";
      equal(
        (await which(relativePath))?.toLowerCase(),
        (relativePath + ".exe").toLowerCase(),
      );
      equal(
        whichSync(relativePath)?.toLowerCase(),
        (relativePath + ".exe").toLowerCase(),
      );
      const absPath = path.join(tempPath, "my-custom-binary");
      equal(
        (await which(absPath))?.toLowerCase(),
        exePath.toLowerCase(),
      );
      equal(
        whichSync(absPath)?.toLowerCase(),
        exePath.toLowerCase(),
      );
    });
  },
);

test("should return path-like command as-is when file exists", async () => {
  await withTempDir(async (tempPath) => {
    const filePath = path.join(
      tempPath,
      "existing-file" + (isWindows ? ".exe" : ""),
    );
    fs.copyFileSync(expectedCurlLocation, filePath);
    equal(
      (await which(filePath))?.toLowerCase(),
      filePath.toLowerCase(),
    );
    equal(
      whichSync(filePath)?.toLowerCase(),
      filePath.toLowerCase(),
    );
  });
});

test("should return undefined for a path-like command that doesn't exist", async () => {
  const missing = path.join(os.tmpdir(), "definitely-missing-binary-xyz");
  equal(await which(missing), undefined);
  equal(whichSync(missing), undefined);
});

const eaccesErr = Object.assign(new Error("EACCES"), { code: "EACCES" });
const enoentErr = Object.assign(new Error("ENOENT"), { code: "ENOENT" });

test("should fall back via lstat when stat fails with EACCES (Windows app exec alias)", async () => {
  // Simulates a Windows Store app execution alias: stat fails (EACCES on
  // the reparse point), but lstat reports the entry as a regular file.
  await runTest(async (which) => {
    const target = "C:\\WindowsApps\\winget.EXE";
    const environment: Environment = {
      env(key) {
        if (key === "PATH") return "C:\\WindowsApps";
        if (key === "PATHEXT") return ".EXE";
        return undefined;
      },
      stat() {
        return Promise.reject(eaccesErr);
      },
      statSync() {
        throw eaccesErr;
      },
      lstat(p) {
        return p.replace(/\//g, "\\") === target
          ? Promise.resolve({ isFile: true, isSymlink: false })
          : Promise.reject(enoentErr);
      },
      lstatSync(p) {
        if (p.replace(/\//g, "\\") === target) {
          return { isFile: true, isSymlink: false };
        }
        throw enoentErr;
      },
      readLink() {
        return Promise.reject(new Error("not a symlink"));
      },
      readLinkSync() {
        throw new Error("not a symlink");
      },
      isWindows: true,
    };
    const result = (await which("winget", environment))?.replace(/\//g, "\\");
    equal(result, target);
  });
});

test("should walk the symlink chain when stat fails with EACCES", async () => {
  // A symlink in PATH whose target stat can't traverse. The library should
  // follow it via lstat+readLink until reaching a regular file.
  await runTest(async (which) => {
    const link = "C:\\bin\\my-winget.EXE";
    const finalTarget = "C:\\Apps\\winget.exe";
    const environment: Environment = {
      env(key) {
        if (key === "PATH") return "C:\\bin";
        if (key === "PATHEXT") return ".EXE";
        return undefined;
      },
      stat() {
        return Promise.reject(eaccesErr);
      },
      statSync() {
        throw eaccesErr;
      },
      lstat(p) {
        const n = p.replace(/\//g, "\\");
        if (n === link) {
          return Promise.resolve({ isFile: false, isSymlink: true });
        }
        if (n === finalTarget) {
          return Promise.resolve({ isFile: true, isSymlink: false });
        }
        return Promise.reject(enoentErr);
      },
      lstatSync(p) {
        const n = p.replace(/\//g, "\\");
        if (n === link) return { isFile: false, isSymlink: true };
        if (n === finalTarget) return { isFile: true, isSymlink: false };
        throw enoentErr;
      },
      readLink(p) {
        if (p.replace(/\//g, "\\") === link) {
          return Promise.resolve(finalTarget);
        }
        return Promise.reject(new Error("not a symlink"));
      },
      readLinkSync(p) {
        if (p.replace(/\//g, "\\") === link) return finalTarget;
        throw new Error("not a symlink");
      },
      isWindows: true,
    };
    const result = (await which("my-winget", environment))?.replace(
      /\//g,
      "\\",
    );
    equal(result, link);
  });
});

test("should rethrow Deno NotCapable errors from stat", async () => {
  // Simulates a Deno runtime permission denial (missing --allow-read):
  // a NotCapable error. Must NOT be silently swallowed.
  class NotCapable extends Error {
    constructor(msg: string) {
      super(msg);
      this.name = "NotCapable";
    }
  }
  const notCapableErr = new NotCapable("Requires read access");
  const environment: Environment = {
    env(key) {
      if (key === "PATH") return "/usr/bin";
      return undefined;
    },
    stat() {
      return Promise.reject(notCapableErr);
    },
    statSync() {
      throw notCapableErr;
    },
    lstat() {
      return Promise.reject(new Error("should not be called"));
    },
    lstatSync() {
      throw new Error("should not be called");
    },
    readLink() {
      return Promise.reject(new Error("should not be called"));
    },
    readLinkSync() {
      throw new Error("should not be called");
    },
    isWindows: false,
  };
  // Stub Deno.errors.NotCapable for the instanceof check.
  // deno-lint-ignore no-explicit-any
  const deno = (globalThis as any).Deno;
  if (deno != null) {
    const prevNC = deno.errors?.NotCapable;
    deno.errors = deno.errors ?? {};
    deno.errors.NotCapable = NotCapable;
    try {
      await rejects(which("anything", environment), NotCapable);
      throws(() => whichSync("anything", environment), NotCapable);
    } finally {
      deno.errors.NotCapable = prevNC;
    }
  }
});

test("should skip PATH entries where stat fails with an os permission error", async () => {
  // Simulates an inaccessible directory on PATH (e.g. running in a sandbox).
  // Like bash, the search should continue to later PATH entries instead of
  // throwing (https://github.com/dsherret/deno-which/issues/19).
  class PermissionDenied extends Error {
    code = "EPERM";
    constructor(msg: string) {
      super(msg);
      this.name = "PermissionDenied";
    }
  }
  const osPermErr = new PermissionDenied(
    "Operation not permitted (os error 1)",
  );
  const environment: Environment = {
    env(key) {
      if (key === "PATH") return "/denied:/usr/bin";
      return undefined;
    },
    stat(p) {
      return Promise.resolve(this.statSync(p));
    },
    statSync(p) {
      if (p.startsWith("/denied/")) {
        throw osPermErr;
      }
      if (p === "/usr/bin/some-command") {
        return { isFile: true };
      }
      throw new Error("not found");
    },
    lstat() {
      return Promise.reject(new Error("should not be called"));
    },
    lstatSync() {
      throw new Error("should not be called");
    },
    readLink() {
      return Promise.reject(new Error("should not be called"));
    },
    readLinkSync() {
      throw new Error("should not be called");
    },
    isWindows: false,
  };
  equal(await which("some-command", environment), "/usr/bin/some-command");
  equal(whichSync("some-command", environment), "/usr/bin/some-command");
});

test("should skip files without execute permission on non-windows", async () => {
  // https://github.com/dsherret/deno-which/issues/25
  const modes: Record<string, number | null | undefined> = {
    "/a/mytool": 0o644,
    "/b/mytool": 0o755,
    "/a/other": 0o644,
    "/a/user-exec": 0o744,
    "/a/no-mode": undefined,
    "/a/null-mode": null,
  };
  function createEnvironment(isWindows: boolean): Environment {
    return {
      env(key) {
        if (key === "PATH") return isWindows ? "/a;/b" : "/a:/b";
        if (key === "PATHEXT") return ".EXE";
        return undefined;
      },
      stat(p) {
        return Promise.resolve(this.statSync(p));
      },
      statSync(p) {
        p = p.replaceAll("\\", "/");
        if (p in modes) {
          return { isFile: true, mode: modes[p] };
        }
        throw new Error("not found");
      },
      lstat() {
        return Promise.reject(new Error("should not be called"));
      },
      lstatSync() {
        throw new Error("should not be called");
      },
      readLink() {
        return Promise.reject(new Error("should not be called"));
      },
      readLinkSync() {
        throw new Error("should not be called");
      },
      isWindows,
    };
  }

  await runTest(async (which) => {
    const environment = createEnvironment(false);
    equal(await which("mytool", environment), "/b/mytool");
    equal(await which("other", environment), undefined);
    equal(await which("user-exec", environment), "/a/user-exec");
    // no mode provided, so execute permission can't be checked
    equal(await which("no-mode", environment), "/a/no-mode");
    equal(await which("null-mode", environment), "/a/null-mode");
    // path-like commands are checked as well
    equal(await which("/a/mytool", environment), undefined);
    equal(await which("/b/mytool", environment), "/b/mytool");

    // opting out of the check
    const options = { requireExecutable: false };
    equal(await which("mytool", environment, options), "/a/mytool");
    equal(await which("other", environment, options), "/a/other");
    equal(await which("/a/mytool", environment, options), "/a/mytool");

    // mode is ignored on windows
    equal(
      await which("other.exe", {
        ...createEnvironment(true),
        statSync(p) {
          if (p === "\\a\\other.exe") {
            return { isFile: true, mode: 0o644 };
          }
          throw new Error("not found");
        },
      }),
      "\\a\\other.exe",
    );
  });
});

test(
  "should skip non-executable files on PATH",
  { skip: isWindows },
  async () => {
    await withTempDir(async (tempPath) => {
      const dirA = path.join(tempPath, "a");
      const dirB = path.join(tempPath, "b");
      fs.mkdirSync(dirA);
      fs.mkdirSync(dirB);
      const nonExecPath = path.join(dirA, "mytool");
      const execPath = path.join(dirB, "mytool");
      fs.writeFileSync(nonExecPath, "data\n", { mode: 0o644 });
      fs.writeFileSync(execPath, "#!/bin/sh\necho hi\n", { mode: 0o755 });
      fs.chmodSync(nonExecPath, 0o644);
      fs.chmodSync(execPath, 0o755);
      const originalPath = process.env.PATH;
      process.env.PATH = dirA + ":" + dirB;
      try {
        equal(await which("mytool"), execPath);
        equal(whichSync("mytool"), execPath);
        equal(await which(nonExecPath), undefined);
        equal(whichSync(nonExecPath), undefined);
        const options = { requireExecutable: false };
        const env = new RealEnvironment();
        equal(await which("mytool", env, options), nonExecPath);
        equal(whichSync("mytool", env, options), nonExecPath);
        equal(await which(nonExecPath, env, options), nonExecPath);
        equal(whichSync(nonExecPath, env, options), nonExecPath);
      } finally {
        if (originalPath != null) {
          process.env.PATH = originalPath;
        } else {
          delete process.env.PATH;
        }
      }
    });
  },
);

test("should get the path to a symlink", async () => {
  await withTempDir(async (tempPath) => {
    const newCurlPath = path.join(
      tempPath,
      "temp-curl-deno-which" + (isWindows ? ".exe" : ""),
    );
    fs.symlinkSync(expectedCurlLocation, newCurlPath);
    const originalPath = process.env.PATH;
    process.env.PATH = tempPath + (isWindows ? ";" : ":") +
      (originalPath ?? "");
    try {
      equal(
        (await which("temp-curl-deno-which"))?.toLowerCase(),
        newCurlPath.toLowerCase(),
      );
      equal(
        whichSync("temp-curl-deno-which")?.toLowerCase(),
        newCurlPath.toLowerCase(),
      );
    } finally {
      if (originalPath != null) {
        process.env.PATH = originalPath;
      } else {
        delete process.env.PATH;
      }
    }
  });
});

test("should resolve a command from a PATH entry that uses forward slashes on windows", async () => {
  // stat here rejects mixed-slash paths, so it only matches fully backslashed.
  await runTest(async (which) => {
    const target = ".\\bin\\foo.CMD";
    const environment: Environment = {
      env(key) {
        if (key === "PATH") return "./bin";
        if (key === "PATHEXT") return ".CMD";
        return undefined;
      },
      stat(p) {
        return p === target
          ? Promise.resolve({ isFile: true })
          : Promise.reject(new Error("Not found."));
      },
      statSync(p) {
        if (p === target) {
          return { isFile: true };
        }
        throw new Error("Not found.");
      },
      lstat() {
        return Promise.reject(new Error("not called"));
      },
      lstatSync() {
        throw new Error("not called");
      },
      readLink() {
        return Promise.reject(new Error("not a symlink"));
      },
      readLinkSync() {
        throw new Error("not a symlink");
      },
      isWindows: true,
    };
    equal(await which("foo", environment), target);
  });
});

test("should resolve a command from a UNC PATH entry that uses forward slashes on windows", async () => {
  // The UNC root's leading "\\" must survive slash normalization.
  await runTest(async (which) => {
    const target = "\\\\server\\share\\foo.CMD";
    const environment: Environment = {
      env(key) {
        if (key === "PATH") return "//server/share";
        if (key === "PATHEXT") return ".CMD";
        return undefined;
      },
      stat(p) {
        return p === target
          ? Promise.resolve({ isFile: true })
          : Promise.reject(new Error("Not found."));
      },
      statSync(p) {
        if (p === target) {
          return { isFile: true };
        }
        throw new Error("Not found.");
      },
      lstat() {
        return Promise.reject(new Error("not called"));
      },
      lstatSync() {
        throw new Error("not called");
      },
      readLink() {
        return Promise.reject(new Error("not a symlink"));
      },
      readLinkSync() {
        throw new Error("not a symlink");
      },
      isWindows: true,
    };
    equal(await which("foo", environment), target);
  });
});

test("should return undefined for empty, trailing-separator, and dot directory commands", async () => {
  await runTest(async (which) => {
    for (const isWindows of [false, true]) {
      let statCalls = 0;
      let requestPermissionCalls = 0;
      const environment: Environment = {
        env(key) {
          if (key === "PATH") return isWindows ? "C:\\bin" : "/usr/bin";
          if (key === "PATHEXT") return ".EXE;.CMD";
          return undefined;
        },
        stat() {
          statCalls++;
          return Promise.resolve({ isFile: true, mode: 0o755 });
        },
        statSync() {
          statCalls++;
          return { isFile: true, mode: 0o755 };
        },
        lstat() {
          return Promise.reject(new Error("should not be called"));
        },
        lstatSync() {
          throw new Error("should not be called");
        },
        readLink() {
          return Promise.reject(new Error("should not be called"));
        },
        readLinkSync() {
          throw new Error("should not be called");
        },
        requestPermission() {
          requestPermissionCalls++;
        },
        isWindows,
      };

      const invalidCommands = isWindows
        ? [
          "",
          "/",
          "\\",
          "./",
          ".\\",
          "C:\\bin\\",
          ".",
          "..",
          "/.",
          "/..",
          "\\.",
          "\\..",
          "\\\\.",
          "./.",
          "./..",
          ".\\.",
          ".\\..",
          "C:\\bin\\.",
          "C:\\bin\\..",
          "C:",
          "c:",
          "C:.",
          "C:..",
        ]
        : [
          "",
          "/",
          "./",
          "/usr/bin/",
          ".",
          "..",
          "/.",
          "/..",
          "./.",
          "./..",
          "/usr/bin/.",
          "/usr/bin/..",
        ];
      for (const cmd of invalidCommands) {
        equal(await which(cmd, environment), undefined);
      }
      equal(statCalls, 0);
      equal(requestPermissionCalls, 0);

      // valid filenames starting or ending with dots should still be probed
      equal(await which("./.hidden", environment), "./.hidden");
      equal(
        await which("tool.", environment),
        isWindows ? "C:\\bin\\tool..EXE" : "/usr/bin/tool.",
      );
      equal(
        await which("tool..", environment),
        isWindows ? "C:\\bin\\tool...EXE" : "/usr/bin/tool..",
      );
      equal(
        await which("...", environment),
        isWindows ? "C:\\bin\\....EXE" : "/usr/bin/...",
      );
      equal(await which("./...", environment), "./...");
      equal(
        await which(".exe", environment),
        isWindows ? "C:\\bin\\.exe" : "/usr/bin/.exe",
      );
      if (!isWindows) {
        for (const cmd of ["\\", "foo\\", "\\.", "\\..", "C:", "C:.", "C:.."]) {
          equal(await which(cmd, environment), "/usr/bin/" + cmd);
        }
      }
    }
  });
});

test("should fall back to default PATHEXT when PATHEXT is empty on windows", async () => {
  await runTest(async (which) => {
    for (const pathExt of ["", " ; ; ", undefined]) {
      const files = new Set([
        "C:\\bin\\tool.EXE",
        "C:\\bin\\other.exe",
        "./local-tool.EXE",
      ]);
      const environment: Environment = {
        env(key) {
          if (key === "PATH") return "C:\\bin";
          if (key === "PATHEXT") return pathExt;
          return undefined;
        },
        stat(p) {
          return Promise.resolve(this.statSync(p));
        },
        statSync(p) {
          if (files.has(p)) {
            return { isFile: true };
          }
          throw new Error("not found");
        },
        lstat() {
          return Promise.reject(new Error("not called"));
        },
        lstatSync() {
          throw new Error("not called");
        },
        readLink() {
          return Promise.reject(new Error("not called"));
        },
        readLinkSync() {
          throw new Error("not called");
        },
        isWindows: true,
      };
      equal(await which("tool", environment), "C:\\bin\\tool.EXE");
      equal(await which("other.exe", environment), "C:\\bin\\other.exe");
      equal(await which("./local-tool", environment), "./local-tool.EXE");
    }
  });
});

test("should handle quoted PATH entries on windows", async () => {
  await runTest(async (which) => {
    const files = new Set([
      "C:\\Program Files\\Git\\cmd\\git.EXE",
      "C:\\Trailing\\Slash\\trail.EXE",
      "C:\\My;App\\bin\\semi.EXE",
      "C:\\Program Files\\Tools\\partial.EXE",
      "C:\\Forward\\Dir\\fwd.EXE",
      "C:\\Unclosed;Dir\\unclosed.EXE",
    ]);
    const environment: Environment = {
      env(key) {
        if (key === "PATH") {
          return '"" ; "C:\\Program Files\\Git\\cmd";"C:\\Trailing\\Slash\\";"C:\\My;App\\bin";C:\\"Program Files"\\Tools;"C:/Forward/Dir";"C:\\Unclosed;Dir';
        }
        if (key === "PATHEXT") return ".EXE";
        return undefined;
      },
      stat(p) {
        return Promise.resolve(this.statSync(p));
      },
      statSync(p) {
        if (files.has(p)) {
          return { isFile: true };
        }
        throw new Error("not found");
      },
      lstat() {
        return Promise.reject(new Error("not called"));
      },
      lstatSync() {
        throw new Error("not called");
      },
      readLink() {
        return Promise.reject(new Error("not called"));
      },
      readLinkSync() {
        throw new Error("not called");
      },
      isWindows: true,
    };
    equal(
      await which("git", environment),
      "C:\\Program Files\\Git\\cmd\\git.EXE",
    );
    equal(
      await which("trail", environment),
      "C:\\Trailing\\Slash\\trail.EXE",
    );
    equal(await which("semi", environment), "C:\\My;App\\bin\\semi.EXE");
    equal(
      await which("partial", environment),
      "C:\\Program Files\\Tools\\partial.EXE",
    );
    equal(await which("fwd", environment), "C:\\Forward\\Dir\\fwd.EXE");
    equal(
      await which("unclosed", environment),
      "C:\\Unclosed;Dir\\unclosed.EXE",
    );
  });
});

test("should preserve quotes in PATH entries on non-windows", async () => {
  await runTest(async (which) => {
    const target = '/tmp/"quoted"/tool';
    const environment: Environment = {
      env(key) {
        if (key === "PATH") return '/tmp/"quoted"';
        return undefined;
      },
      stat(p) {
        return Promise.resolve(this.statSync(p));
      },
      statSync(p) {
        if (p === target) {
          return { isFile: true, mode: 0o755 };
        }
        throw new Error("not found");
      },
      lstat() {
        return Promise.reject(new Error("not called"));
      },
      lstatSync() {
        throw new Error("not called");
      },
      readLink() {
        return Promise.reject(new Error("not called"));
      },
      readLinkSync() {
        throw new Error("not called");
      },
      isWindows: false,
    };
    equal(await which("tool", environment), target);
  });
});

test("should collapse extra leading slashes on UNC PATH entries on windows", async () => {
  await runTest(async (which) => {
    for (
      const pathEntry of [
        "///server/share",
        "\\\\/server/share",
        "\\\\\\server\\share",
      ]
    ) {
      const target = "\\\\server\\share\\foo.CMD";
      const environment: Environment = {
        env(key) {
          if (key === "PATH") return pathEntry;
          if (key === "PATHEXT") return ".CMD";
          return undefined;
        },
        stat(p) {
          return Promise.resolve(this.statSync(p));
        },
        statSync(p) {
          if (p === target) {
            return { isFile: true };
          }
          throw new Error("not found");
        },
        lstat() {
          return Promise.reject(new Error("not called"));
        },
        lstatSync() {
          throw new Error("not called");
        },
        readLink() {
          return Promise.reject(new Error("not called"));
        },
        readLinkSync() {
          throw new Error("not called");
        },
        isWindows: true,
      };
      equal(await which("foo", environment), target);
    }
  });
});

test("should preserve drive/share root and normalize verbatim paths when walking windows symlinks", async () => {
  await runTest(async (which) => {
    const links: Record<string, string> = {
      "D:\\bin\\root-rel.EXE": "\\Apps\\winget.exe",
      "\\\\server\\share\\bin\\unc-root-rel.EXE": "\\Apps\\winget.exe",
      "D:\\bin\\drive-rel.EXE": "E:link.exe",
      "E:link.exe": "winget.exe",
      "D:\\bin\\nt-path.EXE": "\\??\\C:\\mid\\link.exe",
      "\\??\\C:\\mid\\link.exe": "..\\Apps/winget.exe",
      "D:\\bin\\nt-root-rel.EXE": "\\??\\C:\\mid\\root-link.exe",
      "\\??\\C:\\mid\\root-link.exe": "\\Tools\\winget.exe",
      "C:\\bin\\verbatim.EXE": "\\\\?\\C:\\mid\\link.exe",
      "\\\\?\\C:\\mid\\link.exe": "..\\..\\..\\Apps/winget.exe",
      "C:\\bin\\verbatim-root-rel.EXE": "\\\\?\\C:\\mid\\root-link.exe",
      "\\\\?\\C:\\mid\\root-link.exe": "/Apps/../Tools/winget.exe",
      "C:\\bin\\verbatim-unc.EXE": "\\\\?\\UNC\\server\\share\\mid\\link.exe",
      "\\\\?\\UNC\\server\\share\\mid\\link.exe": "..\\..\\Apps\\winget.exe",
      "C:\\bin\\verbatim-unc-root-rel.EXE":
        "\\\\?\\UNC\\server\\share\\mid\\root-link.exe",
      "\\\\?\\UNC\\server\\share\\mid\\root-link.exe": "\\Apps\\winget.exe",
      "C:\\bin\\verbatim-vol.EXE": "\\\\?\\Volume{1234}\\mid\\link.exe",
      "\\\\?\\Volume{1234}\\mid\\link.exe": "\\Apps\\winget.exe",
      "C:\\bin\\verbatim-bare-root.EXE": "\\\\?\\C:",
      "\\\\?\\C:": "winget.exe",
      "C:\\bin\\device-unc.EXE": "\\\\.\\UNC\\server\\share\\mid\\link.exe",
      "\\\\.\\UNC\\server\\share\\mid\\link.exe": "\\Apps\\winget.exe",
      "rel\\rel-root-rel.EXE": "\\RootOnly\\winget.exe",
    };
    const files = new Set([
      "D:\\Apps\\winget.exe",
      "\\\\server\\share\\Apps\\winget.exe",
      "E:winget.exe",
      "\\??\\C:\\Apps\\winget.exe",
      "\\??\\C:\\Tools\\winget.exe",
      "\\\\?\\C:\\Apps\\winget.exe",
      "\\\\?\\C:\\Tools\\winget.exe",
      "\\\\?\\C:\\winget.exe",
      "\\\\?\\UNC\\server\\share\\Apps\\winget.exe",
      "\\\\?\\Volume{1234}\\Apps\\winget.exe",
      "\\\\.\\UNC\\server\\share\\Apps\\winget.exe",
      "\\RootOnly\\winget.exe",
    ]);
    const environment: Environment = {
      env(key) {
        if (key === "PATH") {
          return "D:\\bin;\\\\server\\share\\bin;C:\\bin;rel";
        }
        if (key === "PATHEXT") return ".EXE";
        return undefined;
      },
      stat() {
        return Promise.reject(eaccesErr);
      },
      statSync() {
        throw eaccesErr;
      },
      lstat(p) {
        return Promise.resolve(this.lstatSync(p));
      },
      lstatSync(p) {
        if (p in links) {
          return { isFile: false, isSymlink: true };
        }
        if (files.has(p)) {
          return { isFile: true, isSymlink: false };
        }
        throw enoentErr;
      },
      readLink(p) {
        return Promise.resolve(this.readLinkSync(p));
      },
      readLinkSync(p) {
        if (p in links) {
          return links[p];
        }
        throw new Error("not a symlink");
      },
      isWindows: true,
    };
    equal(await which("root-rel", environment), "D:\\bin\\root-rel.EXE");
    equal(
      await which("unc-root-rel", environment),
      "\\\\server\\share\\bin\\unc-root-rel.EXE",
    );
    equal(await which("drive-rel", environment), "D:\\bin\\drive-rel.EXE");
    equal(await which("nt-path", environment), "D:\\bin\\nt-path.EXE");
    equal(await which("nt-root-rel", environment), "D:\\bin\\nt-root-rel.EXE");
    equal(await which("verbatim", environment), "C:\\bin\\verbatim.EXE");
    equal(
      await which("verbatim-root-rel", environment),
      "C:\\bin\\verbatim-root-rel.EXE",
    );
    equal(
      await which("verbatim-unc", environment),
      "C:\\bin\\verbatim-unc.EXE",
    );
    equal(
      await which("verbatim-unc-root-rel", environment),
      "C:\\bin\\verbatim-unc-root-rel.EXE",
    );
    equal(
      await which("verbatim-vol", environment),
      "C:\\bin\\verbatim-vol.EXE",
    );
    equal(
      await which("verbatim-bare-root", environment),
      "C:\\bin\\verbatim-bare-root.EXE",
    );
    equal(await which("device-unc", environment), "C:\\bin\\device-unc.EXE");
    equal(
      await which("rel-root-rel", environment),
      "rel\\rel-root-rel.EXE",
    );
  });
});

test("should stop early on windows symlink cycles", async () => {
  await runTest(async (which) => {
    const links: Record<string, string> = {
      "C:\\bin\\empty.EXE": "",
      "C:\\bin\\self.EXE": "C:\\bin\\self.exe",
      "C:\\bin\\two-hop-a.EXE": "C:\\bin\\two-hop-b.exe",
      "C:\\bin\\two-hop-b.exe": "C:\\bin\\two-hop-a.exe",
      "C:\\bin\\cycle-a.EXE": "C:\\bin\\cycle-b.exe",
      "C:\\bin\\cycle-b.exe": "C:\\bin\\cycle-c.exe",
      "C:\\bin\\cycle-c.exe": "C:\\bin\\cycle-b.exe",
    };
    let lstatCalls = 0;
    const environment: Environment = {
      env(key) {
        if (key === "PATH") return "C:\\bin";
        if (key === "PATHEXT") return ".EXE";
        return undefined;
      },
      stat() {
        return Promise.reject(eaccesErr);
      },
      statSync() {
        throw eaccesErr;
      },
      lstat(p) {
        return Promise.resolve(this.lstatSync(p));
      },
      lstatSync(p) {
        lstatCalls++;
        if (p in links) {
          return { isFile: false, isSymlink: true };
        }
        throw enoentErr;
      },
      readLink(p) {
        return Promise.resolve(this.readLinkSync(p));
      },
      readLinkSync(p) {
        if (p in links) {
          return links[p];
        }
        throw new Error("not a symlink");
      },
      isWindows: true,
    };

    lstatCalls = 0;
    equal(await which("empty", environment), undefined);
    equal(lstatCalls, 1);

    lstatCalls = 0;
    equal(await which("self", environment), undefined);
    equal(lstatCalls, 1);

    lstatCalls = 0;
    equal(await which("two-hop-a", environment), undefined);
    equal(lstatCalls, 2);

    lstatCalls = 0;
    equal(await which("cycle-a", environment), undefined);
    equal(lstatCalls, 3);
  });
});

test("should rethrow Node.js ERR_ACCESS_DENIED permission errors", async () => {
  const accessDeniedErr = Object.assign(
    new Error("Access to this API has been restricted."),
    { code: "ERR_ACCESS_DENIED" },
  );

  // from stat / statSync
  const statEnv: Environment = {
    env(key) {
      if (key === "PATH") return "/usr/bin";
      return undefined;
    },
    stat() {
      return Promise.reject(accessDeniedErr);
    },
    statSync() {
      throw accessDeniedErr;
    },
    lstat() {
      return Promise.reject(new Error("should not be called"));
    },
    lstatSync() {
      throw new Error("should not be called");
    },
    readLink() {
      return Promise.reject(new Error("should not be called"));
    },
    readLinkSync() {
      throw new Error("should not be called");
    },
    isWindows: false,
  };
  await rejects(which("anything", statEnv), (err) => err === accessDeniedErr);
  throws(
    () => whichSync("anything", statEnv),
    (err) => err === accessDeniedErr,
  );

  // from lstat / lstatSync during Windows EACCES fallback
  const lstatEnv: Environment = {
    env(key) {
      if (key === "PATH") return "C:\\WindowsApps";
      if (key === "PATHEXT") return ".EXE";
      return undefined;
    },
    stat() {
      return Promise.reject(eaccesErr);
    },
    statSync() {
      throw eaccesErr;
    },
    lstat() {
      return Promise.reject(accessDeniedErr);
    },
    lstatSync() {
      throw accessDeniedErr;
    },
    readLink() {
      return Promise.reject(new Error("should not be called"));
    },
    readLinkSync() {
      throw new Error("should not be called");
    },
    isWindows: true,
  };
  await rejects(which("winget", lstatEnv), (err) => err === accessDeniedErr);
  throws(
    () => whichSync("winget", lstatEnv),
    (err) => err === accessDeniedErr,
  );

  // from readLink / readLinkSync during Windows symlink walk
  const readLinkEnv: Environment = {
    ...lstatEnv,
    lstat() {
      return Promise.resolve({ isFile: false, isSymlink: true });
    },
    lstatSync() {
      return { isFile: false, isSymlink: true };
    },
    readLink() {
      return Promise.reject(accessDeniedErr);
    },
    readLinkSync() {
      throw accessDeniedErr;
    },
  };
  await rejects(which("winget", readLinkEnv), (err) => err === accessDeniedErr);
  throws(
    () => whichSync("winget", readLinkEnv),
    (err) => err === accessDeniedErr,
  );
});

test(
  "should not trigger globalThis.process lazy getter in Deno",
  { skip: !("Deno" in globalThis) },
  () => {
    // deno-lint-ignore no-explicit-any
    const deno = (globalThis as any).Deno;
    const modUrl = new URL("./mod.ts", import.meta.url).href;
    const script = [
      'const before = Object.getOwnPropertyDescriptor(globalThis, "process")?.get;',
      `const mod = await import(${JSON.stringify(modUrl)});`,
      'mod.whichSync("curl");',
      'await mod.which("curl");',
      'const after = Object.getOwnPropertyDescriptor(globalThis, "process")?.get;',
      "if (before !== undefined && after !== before) {",
      '  throw new Error("globalThis.process getter was triggered");',
      "}",
    ].join("\n");
    execFileSync(deno.execPath(), ["eval", script], { stdio: "pipe" });
  },
);

test("should honor overridden or patched statSync/lstatSync on RealEnvironment", () => {
  class CustomRealEnvironment extends RealEnvironment {
    statSyncCalls = 0;
    lstatSyncCalls = 0;

    override get isWindows(): boolean {
      return true;
    }

    override env(key: string): string | undefined {
      if (key === "PATH") return "C:\\bin";
      if (key === "PATHEXT") return ".EXE";
      return undefined;
    }

    override statSync(): never {
      this.statSyncCalls++;
      throw eaccesErr;
    }

    override lstatSync(p: string) {
      this.lstatSyncCalls++;
      if (p === "C:\\bin\\app.EXE") {
        return { isFile: true, isSymlink: false };
      }
      throw enoentErr;
    }
  }

  const subEnv = new CustomRealEnvironment();
  equal(whichSync("app", subEnv), "C:\\bin\\app.EXE");
  equal(subEnv.statSyncCalls, 1);
  equal(subEnv.lstatSyncCalls, 1);

  // instance-level override
  let instanceStatCalls = 0;
  const instanceEnv = new RealEnvironment();
  instanceEnv.statSync = () => {
    instanceStatCalls++;
    return { isFile: true, mode: 0o755 };
  };
  equal(
    whichSync("./custom-instance-cmd", instanceEnv),
    "./custom-instance-cmd",
  );
  equal(instanceStatCalls, 1);

  // prototype-level patch (e.g. spies/mocks)
  const originalStatSync = RealEnvironment.prototype.statSync;
  const originalLstatSync = RealEnvironment.prototype.lstatSync;
  let protoStatCalls = 0;
  let protoLstatCalls = 0;
  try {
    RealEnvironment.prototype.statSync = () => {
      protoStatCalls++;
      throw eaccesErr;
    };
    RealEnvironment.prototype.lstatSync = () => {
      protoLstatCalls++;
      return { isFile: true, isSymlink: false };
    };
    class WindowsRealEnv extends RealEnvironment {
      override get isWindows(): boolean {
        return true;
      }
    }
    equal(
      whichSync("./proto-patched", new WindowsRealEnv()),
      "./proto-patched",
    );
    equal(protoStatCalls, 1);
    equal(protoLstatCalls, 1);
  } finally {
    RealEnvironment.prototype.statSync = originalStatSync;
    RealEnvironment.prototype.lstatSync = originalLstatSync;
  }

  // direct RealEnvironment.statSync/lstatSync throw for missing paths
  const missing = path.join(os.tmpdir(), "definitely-missing-stat-sync-xyz");
  throws(() => new RealEnvironment().statSync(missing));
  throws(() => new RealEnvironment().lstatSync(missing));
});

test("should return undefined for broken symlinks and ENOTDIR paths", async () => {
  await withTempDir(async (tempPath) => {
    const regularFile = path.join(tempPath, "regular-file");
    fs.writeFileSync(regularFile, "data\n");
    const brokenLink = path.join(
      tempPath,
      "broken-link" + (isWindows ? ".exe" : ""),
    );
    fs.symlinkSync(path.join(tempPath, "missing-target"), brokenLink);
    const notDirChild = path.join(regularFile, "child");

    equal(await which(brokenLink), undefined);
    equal(whichSync(brokenLink), undefined);
    equal(await which(notDirChild), undefined);
    equal(whichSync(notDirChild), undefined);
  });
});

test("should deduplicate PATH and PATHEXT entries", async () => {
  await runTest(async (which) => {
    // POSIX duplicate PATH entries (including trailing-slash variants)
    const posixProbes: string[] = [];
    const posixEnv: Environment = {
      env(key) {
        if (key === "PATH") return "/a:/a/:/b:/a:/b/";
        return undefined;
      },
      stat(p) {
        return Promise.resolve(this.statSync(p));
      },
      statSync(p) {
        posixProbes.push(p);
        throw enoentErr;
      },
      lstat() {
        return Promise.reject(new Error("not called"));
      },
      lstatSync() {
        throw new Error("not called");
      },
      readLink() {
        return Promise.reject(new Error("not called"));
      },
      readLinkSync() {
        throw new Error("not called");
      },
      isWindows: false,
    };
    equal(await which("missing", posixEnv), undefined);
    equal(posixProbes.join(","), "/a/missing,/b/missing");

    // Windows duplicate PATH (mixed-slash & trailing-slash) and PATHEXT (case-insensitive)
    const winProbes: string[] = [];
    const winPermRequests: string[] = [];
    const winEnv: Environment = {
      env(key) {
        if (key === "PATH") {
          return "C:/bin;C:\\bin;C:\\bin\\;C:\\other;C:/other/";
        }
        if (key === "PATHEXT") return ".EXE;.exe;.CMD;.cmd;.EXE";
        return undefined;
      },
      stat(p) {
        return Promise.resolve(this.statSync(p));
      },
      statSync(p) {
        winProbes.push(p);
        if (p === "C:\\other\\explicit.cmd") {
          return { isFile: true };
        }
        throw enoentErr;
      },
      lstat() {
        return Promise.reject(new Error("not called"));
      },
      lstatSync() {
        throw new Error("not called");
      },
      readLink() {
        return Promise.reject(new Error("not called"));
      },
      readLinkSync() {
        throw new Error("not called");
      },
      requestPermission(folderPath) {
        winPermRequests.push(folderPath);
      },
      isWindows: true,
    };
    equal(await which("missing", winEnv), undefined);
    equal(winPermRequests.join(","), "C:\\bin\\,C:\\other\\");
    equal(
      winProbes.join(","),
      "C:\\bin\\missing.EXE,C:\\bin\\missing.CMD,C:\\other\\missing.EXE,C:\\other\\missing.CMD",
    );

    // explicit extension after a duplicate PATHEXT entry bypasses PATHEXT
    winProbes.length = 0;
    equal(await which("explicit.cmd", winEnv), "C:\\other\\explicit.cmd");
    equal(
      winProbes.join(","),
      "C:\\bin\\explicit.cmd,C:\\other\\explicit.cmd",
    );

    // path-like commands also use deduplicated PATHEXT
    winProbes.length = 0;
    equal(await which("./missing", winEnv), undefined);
    equal(winProbes.join(","), "./missing,./missing.EXE,./missing.CMD");
  });
});

test("should short-circuit on empty PATH and read isWindows once per lookup", async () => {
  await runTest(async (which) => {
    for (const pathVal of ["", undefined]) {
      const envKeys: string[] = [];
      let isWindowsReads = 0;
      let statCalls = 0;
      const environment: Environment = {
        env(key) {
          envKeys.push(key);
          if (key === "PATH") return pathVal;
          return undefined;
        },
        stat() {
          statCalls++;
          return Promise.reject(enoentErr);
        },
        statSync() {
          statCalls++;
          throw enoentErr;
        },
        lstat() {
          return Promise.reject(new Error("not called"));
        },
        lstatSync() {
          throw new Error("not called");
        },
        readLink() {
          return Promise.reject(new Error("not called"));
        },
        readLinkSync() {
          throw new Error("not called");
        },
        get isWindows() {
          isWindowsReads++;
          return true;
        },
      };
      equal(await which("tool", environment), undefined);
      equal(envKeys.join(","), "PATH");
      equal(isWindowsReads, 1);
      equal(statCalls, 0);
    }

    // full multi-dir / multi-PATHEXT search and path-like command each read isWindows once
    let isWindowsReads = 0;
    const probes: string[] = [];
    const searchEnv: Environment = {
      env(key) {
        if (key === "PATH") {
          return '"C:\\bin";C:/bin/;"C:\\bin\\";"C:\\other";C:\\other\\';
        }
        if (key === "PATHEXT") return ".EXE;.CMD";
        return undefined;
      },
      stat(p) {
        return Promise.resolve(this.statSync(p));
      },
      statSync(p) {
        probes.push(p);
        if (p === "C:\\other\\found.CMD" || p === "./local.CMD") {
          return { isFile: true };
        }
        throw enoentErr;
      },
      lstat() {
        return Promise.reject(new Error("not called"));
      },
      lstatSync() {
        throw new Error("not called");
      },
      readLink() {
        return Promise.reject(new Error("not called"));
      },
      readLinkSync() {
        throw new Error("not called");
      },
      get isWindows() {
        isWindowsReads++;
        return true;
      },
    };

    equal(await which("missing", searchEnv), undefined);
    equal(isWindowsReads, 1);
    equal(
      probes.join(","),
      "C:\\bin\\missing.EXE,C:\\bin\\missing.CMD,C:\\other\\missing.EXE,C:\\other\\missing.CMD",
    );

    isWindowsReads = 0;
    equal(await which("found", searchEnv), "C:\\other\\found.CMD");
    equal(isWindowsReads, 1);

    isWindowsReads = 0;
    equal(await which("./local", searchEnv), "./local.CMD");
    equal(isWindowsReads, 1);

    // quoted PATH ending in a closing quote or trailing semicolon
    for (const quotedPath of ['"C:\\bin"', '"C:\\bin";']) {
      const quotedProbes: string[] = [];
      const quotedEnv: Environment = {
        ...searchEnv,
        env(key) {
          if (key === "PATH") return quotedPath;
          if (key === "PATHEXT") return ".EXE";
          return undefined;
        },
        stat(p) {
          return Promise.resolve(this.statSync(p));
        },
        statSync(p) {
          quotedProbes.push(p);
          if (p === "C:\\bin\\app.EXE") {
            return { isFile: true };
          }
          throw enoentErr;
        },
        isWindows: true,
      };
      equal(await which("app", quotedEnv), "C:\\bin\\app.EXE");
      equal(quotedProbes.join(","), "C:\\bin\\app.EXE");
    }
  });
});

async function runTest(
  action: (
    whichFunction: (
      cmd: string,
      environment?: Environment,
      options?: WhichOptions,
    ) => Promise<string | undefined>,
  ) => Promise<void>,
) {
  await action(which);
  await action((cmd, environment, options) => {
    try {
      return Promise.resolve(whichSync(cmd, environment, options));
    } catch (err) {
      return Promise.reject(err);
    }
  });
}

function checkMatches(a: string | undefined, b: string | undefined) {
  if (isWindows) {
    if (a != null) {
      a = a.toLowerCase();
    }
    if (b != null) {
      b = b.toLowerCase();
    }
  }
  equal(a, b);
}

function getLocation(command: string): string {
  const cmd = isWindows ? "where" : "which";
  const output = execFileSync(cmd, [command], { encoding: "utf-8" });
  return output.split(/\r?\n/)[0];
}

async function withTempDir(action: (dirPath: string) => Promise<void> | void) {
  const originalDir = process.cwd();
  const dirPath = fs.mkdtempSync(path.join(os.tmpdir(), "which-test-"));
  process.chdir(dirPath);
  try {
    await action(dirPath);
  } finally {
    process.chdir(originalDir);
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
