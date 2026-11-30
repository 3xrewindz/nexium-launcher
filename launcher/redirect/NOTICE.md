# Local redirect component

`vendor/cobalt` is a modified subset of [Cobalt](https://github.com/Milxnor/Cobalt)
at commit `0227571f530e701af8837f4b66de3665ae64c152`, licensed BSD-3-Clause
(copyright 2023 Milxnor). The full licence text is in `vendor/cobalt/LICENSE`.

Modifications are limited to:

- VEH-only hooking, removing the Detours and MinHook code paths;
- runtime `OGFN_REDIRECT_HOST` / `OGFN_REDIRECT_PORT` overrides;
- file logging through `OGFN_REDIRECT_LOG` instead of a console window;
- no exit/UnsafeEnvironmentPopup hooks.

Cobalt is an SSL/URL redirect for Unreal Engine HTTP clients. It does not
contain game code, Epic credentials, or a certificate. It only makes the local
client send its Epic service requests to a loopback address. It cannot be used
to reach Epic's live services.

Build with `node launcher/redirect/build.js` (requires a C++ toolchain; see
`launcher/redirect/build.js` for the exact command).
