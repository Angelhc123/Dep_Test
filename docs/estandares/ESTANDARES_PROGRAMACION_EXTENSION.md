# Estándares de programación — Extensión de VS Code (`apps/vscode`)

> Documento separado del de `docs/estandares/ESTANDARES_PROGRAMACION.md` porque la extensión es un **paquete independiente** (`depscan-vscode`, se empaqueta y publica como su propio `.vsix`), con tooling distinto (esbuild + `vsce` en vez de `tsc -b`, `@vscode/test-electron` para e2e) y una convención de nombres propia que se documenta explícitamente abajo. Verificado contra `apps/vscode/package.json`, `apps/vscode/tsconfig.json`, `apps/vscode/src/*.ts` y `apps/vscode/test/**`.

---

## 1. Alcance y naturaleza del paquete

- Nombre del paquete: `depscan-vscode`. Versión actual: `0.2.0`. Publicador: `depscan-upt`.
- Punto de entrada: `./dist/extension.js` (bundle generado, no el `.ts` fuente).
- Depende de **`@depscan/core`** como librería (`"devDependencies": { "@depscan/core": "*" }`), igual que la CLI y la API: la extensión **no reimplementa** lógica de escaneo, parseo ni remediación. Toda la inteligencia viene del mismo motor.
- Se activa (`activationEvents`) cuando el espacio de trabajo contiene el manifiesto de cualquiera de los ecosistemas soportados: `package.json`, `requirements*.txt`, `pyproject.toml`, `Pipfile`, `pubspec.yaml`, `go.mod`, `Cargo.toml`, `composer.json`, `Gemfile`, `mix.exs`, `DESCRIPTION`, `renv.lock`, `Project.toml`, `pom.xml`, `build.gradle(.kts)`, `*.csproj`/`*.fsproj`, `packages.config`, `Package.swift`, `Podfile.lock`, `*.cabal`, `stack.yaml.lock`, `conanfile.txt`/`conanfile.py`, entre otros — es decir, la activación ya cubre los ~18 ecosistemas del motor, aunque la `description` del manifiesto (pensada para el Marketplace) todavía solo menciona npm y PyPI; si se actualiza la descripción pública, debe mantenerse esa coherencia.

---

## 2. Convención de nombres: identificadores y archivos **en español**

A diferencia del resto del programa (`packages/core`, `apps/api`, `apps/web`, `apps/cli`), donde los nombres de archivos, funciones y tipos están en **inglés** salvo los comentarios, en la extensión la convención deliberada es **nombrar en español tanto los archivos como los símbolos internos**, reservando el inglés solo para lo que impone la API de VS Code. Es intencional, no una inconsistencia a corregir.

Archivos reales de `apps/vscode/src/`:

| Archivo | Responsabilidad |
|---|---|
| `extension.ts` | Punto de entrada (`activate`/`deactivate`): nombre impuesto por la API de VS Code, no es español ni inglés "de dominio". |
| `agente.ts` | Registra el agente conversacional `@depscan` y sus *skills* para el chat de Copilot/VS Code. |
| `controlador.ts` | Clase `Controlador`: orquesta un escaneo, guarda resultados, aplica correcciones. |
| `manifiestos.ts` | Detecta manifiestos, ubica dependencias en el texto del archivo, decide si un hallazgo supera el umbral configurado. |
| `motor.ts` | Clases `Motor` y `CacheArchivo`: envuelve `@depscan/core` con una caché en disco propia del editor. |
| `proveedores.ts` | Registra los *providers* nativos de VS Code (diagnósticos, code actions, hover, etc.). |
| `telemetria.ts` | Clase `Telemetria`: conteos opcionales y anónimos. |

Identificadores reales (todos camelCase, en español, con la excepción de los nombres que la API de VS Code exige en inglés):

```ts
export function activate(ctx: vscode.ExtensionContext): DepScanApi { ... }
registrarAgente(ctl, ctx);
registrarSkills(ctl);
registrarProveedores(ctl);
ctl.escanear();
ctl.corregirTodas();
ctl.buscarPaquete(nombre);
ctl.mostrarReporte();
esManifiesto(doc);
superaSeveridad(...);
aplicarVersion(...);
ubicarDependencia(...);
```

Reglas derivadas de este criterio:

- **Nombres de comando** (`vscode.commands.registerCommand`): siempre con el prefijo `depscan.` seguido de **camelCase en inglés**, porque son identificadores públicos de la API de VS Code, consumidos también por `package.json` (`contributes.commands`) y por el usuario a través de la paleta de comandos: `depscan.scanWorkspace`, `depscan.showReport`, `depscan.openFinding`, `depscan.fixOne`, `depscan.fixAllDirect`, `depscan.clearCache`, `depscan.contarQuickFix` (este último es un comando interno, de ahí que su nombre sí esté en español: no es una API pública para el usuario, solo lo dispara el propio Quick Fix del editor).
- **Tipos exportados hacia fuera de la extensión** (los que consumen las pruebas e2e o, potencialmente, otra extensión): en inglés cuando describen un concepto de la plataforma (`DepScanApi`), en español cuando describen un concepto de dominio propio (`HallazgoUbicado`).
- Mensajes al usuario (`vscode.window.showErrorMessage`, `showInformationMessage`) siempre en **español**, igual que en la aplicación web.

---

## 3. Compilación

`apps/vscode/tsconfig.json` extiende `tsconfig.base.json` (la misma base estricta que el resto del programa: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, ES2023) con overrides propios del entorno de extensión:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "noEmit": true,
    "composite": false,
    "declaration": false,
    "declarationMap": false,
    "types": ["node", "mocha"],
    "paths": { "@depscan/core": ["../../packages/core/src/index.ts"] },
    "rootDir": "../.."
  },
  "include": ["src", "test/e2e"]
}
```

- **`noEmit: true`**: `tsc` solo se usa para comprobar tipos; el bundle real lo genera `esbuild`, no el compilador de TypeScript.
- **`paths` apunta al código fuente de `@depscan/core`**, no al `.d.ts` compilado: mientras se desarrolla, los cambios en el motor se ven de inmediato en la extensión sin recompilar el core por separado.
- `types: ["node", "mocha"]` porque las pruebas e2e usan Mocha (impuesto por `@vscode/test-cli`), no Vitest.

---

## 4. Empaquetado y build

Scripts reales de `apps/vscode/package.json`:

```json
{
  "build": "node esbuild.mjs",
  "watch": "node esbuild.mjs --watch",
  "package": "node esbuild.mjs --production && vsce package --no-dependencies -o depscan.vsix",
  "test:e2e": "node esbuild.mjs && vscode-test"
}
```

- El bundle de producción se genera con **esbuild** (`esbuild.mjs`), no con `tsc`, para que el `.vsix` final no dependa de `node_modules` en el editor del usuario.
- `vsce package --no-dependencies`: el empaquetado explícitamente **no** incluye `node_modules` (`--no-dependencies`), porque esbuild ya dejó todo resuelto dentro del bundle — evita un `.vsix` innecesariamente pesado.
- El `.vsix` resultante es un artefacto versionado de forma independiente al resto del monorepo (`depscan-vscode@0.2.0` puede no coincidir con la versión de `depscan@0.1.0` de la raíz).

---

## 5. Pruebas

Dos capas, con dos herramientas distintas según lo que prueban:

1. **Unitarias** (`apps/vscode/test/unit/*.test.ts`): usan **Vitest**, igual que el resto del programa — prueban funciones puras del módulo `manifiestos.ts`/`telemetria.ts` sin necesitar VS Code real. Mismo estilo que el resto del repositorio: `describe`/`it` en español, import de `../../src/<archivo>.js` con la extensión `.js` de rigor.

   ```ts
   import { describe, expect, it } from "vitest";
   import {
     aplicarVersion,
     corregible,
     esManifiesto,
     mensajeDiagnostico,
     superaSeveridad,
     ubicarDependencia,
   } from "../../src/manifiestos.js";
   ```

2. **Extremo a extremo** (`apps/vscode/test/e2e/extension.test.ts`): usan **Mocha** sobre **`@vscode/test-electron`** (`vscode-test`), porque necesitan un host real de VS Code levantado — Vitest no puede ejecutarse dentro del proceso del editor. Se corren con `npm run test:e2e`, que primero reconstruye el bundle (`esbuild.mjs`) y luego lanza `vscode-test`.

No se mezclan los dos runners dentro de un mismo archivo: si una prueba necesita la API real de `vscode`, va a `test/e2e` con Mocha; si no la necesita, va a `test/unit` con Vitest.

---

## 6. Telemetría y manejo de errores en comandos

- La telemetría (clase `Telemetria`) es **opcional por diseño**, verificada en cascada antes de registrar cualquier conteo: debe estar fuera de modo de pruebas (`ctx.extensionMode !== vscode.ExtensionMode.Test`), VS Code debe tener la telemetría global activada (`vscode.env.isTelemetryEnabled`) y el usuario debe tener `depscan.telemetry` en `true` en su configuración. Solo registra conteos de eventos (`scan`, `quick_fix`, `fix_all`), nunca nombres de proyecto, rutas ni identidad.
- Todo comando que ejecuta una acción asíncrona del usuario envuelve la llamada en `try/catch` y traduce la excepción a un mensaje legible en español con `vscode.window.showErrorMessage`, en vez de dejar que la excepción llegue sin capturar al host del editor:

  ```ts
  const escanearConAviso = async () => {
    try {
      await ctl.escanear();
      telemetria.registrar("scan");
    } catch (e) {
      void vscode.window.showErrorMessage(`DepScan no pudo escanear: ${(e as Error).message}`);
    }
  };
  ```

- Las llamadas a la API de notificaciones de VS Code que no necesitan esperarse se marcan con `void` explícito (`void vscode.window.showInformationMessage(...)`), misma convención que en el resto del programa para distinguir un fire-and-forget intencional de un `await` olvidado.
- Todo lo que se registra en `ctx.subscriptions` implementa `dispose()` (comandos, *providers*, la caché en disco, la telemetría) para que VS Code pueda liberar los recursos correctamente al desactivar la extensión.

---

## 7. Antes de empaquetar una nueva versión

```bash
npm run build -w depscan-vscode     # esbuild, falla si hay error de tipos relevante vía tsc previo
npm test -w depscan-vscode          # (si existe el alias) o: vitest run apps/vscode/test/unit
npm run test:e2e -w depscan-vscode  # mocha + vscode-test, host real del editor
npm run package -w depscan-vscode   # genera depscan.vsix
```

Subir de versión el `.vsix` (campo `version` en `apps/vscode/package.json`) es una decisión explícita, independiente de la versión del resto del monorepo.
