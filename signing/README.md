# Signing JAM

JAM is signed with Azure Artifact Signing, on a Windows PC that is logged in with the Azure CLI (`az login`). There is no certificate file or password in this repository.

1. Copy `paths.example.bat` to `paths.local.bat` and set the paths to `signtool.exe`, `Azure.CodeSigning.Dlib.dll` and your `metadata.json`.
2. From the repository folder run `build-signed.bat`.

The script installs dependencies, runs the tests, builds the app, and signs `JAM.exe`, the uninstaller and the installer in that order, checking each with `signtool verify /pa /v`. The signed installer is written to `dist\JAM-Setup-<version>.exe`.

Without `JAM_SIGN=1` (for example on GitHub's build machines) the build is left unsigned. WildRig is downloaded by the app at run time and is never signed or changed by JAM.
