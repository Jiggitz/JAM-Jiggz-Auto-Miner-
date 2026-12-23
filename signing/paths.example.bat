@echo off
rem Copy this file to paths.local.bat (which is not committed) and set the three paths.
rem They are the same tools another signed project on this PC already uses.
set "JAM_SIGNTOOL=C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe"
set "JAM_SIGN_DLIB=C:\path\to\Azure.CodeSigning.Dlib.dll"
rem metadata.json holds the Endpoint, CodeSigningAccountName and CertificateProfileName.
set "JAM_SIGN_METADATA=C:\path\to\metadata.json"
