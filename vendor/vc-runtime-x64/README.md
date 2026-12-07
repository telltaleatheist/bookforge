# Visual C++ runtime for mutool.exe (Windows x64)

`mutool.exe` (mupdf 1.27.0's Windows build) imports `VCRUNTIME140.dll`,
`VCRUNTIME140_1.dll` and `MSVCP140.dll`, and mupdf's download does not carry them.
`scripts/download-mupdf.js --platform win32` puts these copies beside it in
`resources/bin/`, so the installer works on a PC without the Visual C++
Redistributable, whichever machine built it (docs/RELEASING.md).

Microsoft Visual C++ 2015-2022 Redistributable (x64), version 14.50.35719.0,
copied from `C:\Windows\System32`. These three files are on Microsoft's list of
files an application may deploy beside itself ("app-local").

| file | sha256 |
|---|---|
| VCRUNTIME140.dll | 184146852727a9db4eea06178716bec3cdbb1015c911f6b0f915b184ad7775b2 |
| VCRUNTIME140_1.dll | e6bfb3662ab4b1969a73441dbe35c96d51441b6bff8cf1fe7430bd5b246ca605 |
| MSVCP140.dll | def46aa6a8f72f27bafac0c43334419486a4d1dcdb6c479a8ef7034b3e1fa4cb |
