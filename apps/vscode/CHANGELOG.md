# Cambios

## 0.2.0

- Todos los ecosistemas del motor: JavaScript (npm, yarn, pnpm, bun), Python, Flutter/Dart, Go, Rust, PHP, Ruby,
  Elixir, R, Julia, Java/Kotlin/Android, .NET, Swift/CocoaPods, Haskell, C/C++ (Conan), GitHub Actions y SBOM.
- Se activa en proyectos de cualquiera de esos ecosistemas, no solo con `package.json` o `requirements.txt`.
- Alertas de salud (malware, deprecados, fin de soporte, licencias) y priorización P0–P6.
- Archivos VEX (`.depscan-vex.json`) para marcar fallas que no afectan al proyecto.
- Telemetría opcional y anónima (cuántos escaneos y correcciones), solo si la telemetría de VS Code está activada;
  se apaga con `depscan.telemetry`.

## 0.1.0

- Subrayado de dependencias vulnerables, hover, Quick Fix con versión segura verificada.
- Panel de hallazgos, barra de estado y reporte HTML.
- Skills para la IA (depscan_scan, depscan_vulnerability, depscan_fix) y agente @depscan.
