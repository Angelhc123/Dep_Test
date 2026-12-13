import { describe, expect, it } from "vitest";
import type { Dependency } from "../src/domain/types.js";
import { ecosystemPlugin } from "../src/ecosystems/index.js";
import { isManifestPath } from "../src/project/files.js";
import { resolveProject } from "../src/resolver/resolve.js";
import { scanProject } from "../src/scan.js";
import { DepsDevClient } from "../src/sources/depsdev/depsdev-client.js";
import type {
  DependencyGraphSource,
  OsvVulnerability,
  ResolvedGraph,
  VulnSource,
} from "../src/sources/ports.js";
import { compareMaven } from "../src/versions/dialects.js";
import { exactVersion, satisfies } from "../src/versions/index.js";

const files = (entries: Record<string, string>) => new Map(Object.entries(entries));
const shape = (deps: Dependency[]) =>
  deps
    .map(
      (d) =>
        `${d.name}@${d.resolved ?? "?"}${d.direct ? " directa" : ""}${d.dev ? " dev" : ""} [${d.resolution}]`,
    )
    .sort();

/** fetch simulado que responde según la URL. */
const fetchByUrl = (routes: Record<string, unknown>): typeof fetch =>
  (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return new Response("no", { status: 404 });
    const body = routes[key];
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;

describe("Versiones de Maven (ComparableVersion) y NuGet", () => {
  it.each([
    ["1.0-alpha-1", "1.0"],
    ["1.0-beta", "1.0-rc"],
    ["1.0-rc1", "1.0"],
    ["1.0-SNAPSHOT", "1.0"],
    ["1.0", "1.0-sp1"],
    ["2.0.0.M1", "2.0.0.RC1"],
    ["1.9", "1.10"],
    ["1.0-sp1", "1.0.1"],
  ])("%s < %s", (a, b) => {
    expect(compareMaven(a, b)).toBeLessThan(0);
    expect(compareMaven(b, a)).toBeGreaterThan(0);
  });

  it("versiones equivalentes", () => {
    expect(compareMaven("1.0.0", "1")).toBe(0);
    expect(compareMaven("5.3.20.RELEASE", "5.3.20")).toBe(0);
    expect(compareMaven("1.0-final", "1.0")).toBe(0);
  });

  it("intervalos [a,b) de Maven y NuGet", () => {
    expect(satisfies("Maven", "1.5", "[1.0,2.0)")).toBe(true);
    expect(satisfies("Maven", "2.0", "[1.0,2.0)")).toBe(false);
    expect(satisfies("Maven", "1.0", "(,1.0]")).toBe(true);
    expect(satisfies("Maven", "3.5", "[1,2),[3,4)")).toBe(true);
    expect(satisfies("Maven", "2.5", "[1,2),[3,4)")).toBe(false);
    expect(exactVersion("Maven", "1.2.3")).toBe("1.2.3");
    expect(exactVersion("Maven", "[1.2.3]")).toBe("1.2.3");
    expect(exactVersion("NuGet", "[13.0.1]")).toBe("13.0.1");
    // En NuGet una versión sola es un mínimo.
    expect(exactVersion("NuGet", "13.0.1")).toBeNull();
    expect(satisfies("NuGet", "14.0.0", "13.0.1")).toBe(true);
    expect(satisfies("NuGet", "13.0.2", "[13.0.1, 14.0.0)")).toBe(true);
  });
});

const POM = `<?xml version="1.0"?>
<project>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>2.7.0</version>
  </parent>
  <artifactId>demo</artifactId>
  <properties>
    <jackson.version>2.13.0</jackson.version>
  </properties>
  <dependencyManagement>
    <dependencies>
      <dependency>
        <groupId>org.apache.logging.log4j</groupId>
        <artifactId>log4j-core</artifactId>
        <version>2.14.1</version>
      </dependency>
    </dependencies>
  </dependencyManagement>
  <dependencies>
    <dependency>
      <groupId>com.fasterxml.jackson.core</groupId>
      <artifactId>jackson-databind</artifactId>
      <version>\${jackson.version}</version>
    </dependency>
    <dependency>
      <groupId>org.apache.logging.log4j</groupId>
      <artifactId>log4j-core</artifactId>
    </dependency>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <!-- <dependency><groupId>x</groupId><artifactId>comentada</artifactId><version>1</version></dependency> -->
    <dependency>
      <groupId>junit</groupId>
      <artifactId>junit</artifactId>
      <version>4.12</version>
      <scope>test</scope>
    </dependency>
  </dependencies>
  <build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-compiler-plugin</artifactId><version>3.8.1</version></plugin></plugins></build>
</project>`;

const CATALOG = `[versions]
okhttp = "4.9.0"
retrofit = { strictly = "2.9.0" }

[libraries]
okhttp = { module = "com.squareup.okhttp3:okhttp", version.ref = "okhttp" }
retrofit-core = { group = "com.squareup.retrofit2", name = "retrofit", version.ref = "retrofit" }
gson = "com.google.code.gson:gson:2.8.6"

[bundles]
network = ["okhttp", "retrofit-core"]

[plugins]
android-application = { id = "com.android.application", version = "8.1.0" }
`;

const GRADLE_KTS = `plugins { id("com.android.application") }
val coroutinesVersion = "1.6.0"
dependencies {
    implementation(libs.bundles.network)
    implementation(libs.gson)
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:$coroutinesVersion")
    implementation(platform("com.google.firebase:firebase-bom:32.0.0"))
    implementation("com.google.firebase:firebase-analytics")
    implementation("androidx.core:core-ktx:\${property("coreKtx")}")
    // implementation("comentada:no:1.0")
    testImplementation("junit:junit:4.13.2")
}
`;

describe("Fase 5: Maven y Gradle", () => {
  it("pom.xml: propiedades, dependencyManagement, ámbito test y dependencias sin versión", async () => {
    const r = await resolveProject(files({ "pom.xml": POM }), {});
    expect(shape(r.dependencies)).toEqual([
      "com.fasterxml.jackson.core:jackson-databind@2.13.0 directa [exact-pin]",
      "junit:junit@4.12 directa dev [exact-pin]",
      "org.apache.logging.log4j:log4j-core@2.14.1 directa [exact-pin]",
      "org.springframework.boot:spring-boot-starter-web@? directa [unknown]",
    ]);
    expect(r.warnings.join()).toContain("POM padre");
  });

  it("Android: build.gradle.kts con catálogo, bundles, variables, BOM y gradle.properties", async () => {
    const r = await resolveProject(
      files({
        "app/build.gradle.kts": GRADLE_KTS,
        "gradle/libs.versions.toml": CATALOG,
        "gradle.properties": "coreKtx=1.9.0\norg.gradle.jvmargs=-Xmx2g\n",
      }),
      {},
    );
    expect(shape(r.dependencies)).toEqual([
      "androidx.core:core-ktx@? directa [unknown]",
      "com.google.code.gson:gson@2.8.6 directa [exact-pin]",
      "com.google.firebase:firebase-analytics@? directa [unknown]",
      "com.google.firebase:firebase-bom@32.0.0 directa [exact-pin]",
      "com.squareup.okhttp3:okhttp@4.9.0 directa [exact-pin]",
      "com.squareup.retrofit2:retrofit@2.9.0 directa [exact-pin]",
      "junit:junit@4.13.2 directa dev [exact-pin]",
      "org.jetbrains.kotlinx:kotlinx-coroutines-android@1.6.0 directa [exact-pin]",
    ]);
    // ${property("coreKtx")} no es una variable simple: queda sin versión con aviso.
    expect(r.warnings.join()).toContain("--write-locks");
    expect(isManifestPath("gradle/libs.versions.toml")).toBe(true);
    expect(isManifestPath("docs/libs.versions.toml")).toBe(false);
  });

  it("Groovy con argumentos con nombre y gradle.lockfile (todas las transitivas)", async () => {
    const r = await resolveProject(
      files({
        "build.gradle": `dependencies {\n  implementation group: 'com.squareup.okhttp3', name: 'okhttp', version: '4.9.0'\n  testImplementation 'junit:junit:4.13.2'\n}\n`,
        "gradle.lockfile": `# This is a Gradle generated file for dependency locking.
com.squareup.okhttp3:okhttp:4.9.0=compileClasspath,runtimeClasspath
com.squareup.okio:okio:2.8.0=compileClasspath,runtimeClasspath
junit:junit:4.13.2=testCompileClasspath,testRuntimeClasspath
org.hamcrest:hamcrest-core:1.3=testCompileClasspath,testRuntimeClasspath
empty=annotationProcessor
`,
      }),
      {},
    );
    expect(shape(r.dependencies)).toEqual([
      "com.squareup.okhttp3:okhttp@4.9.0 directa [lockfile]",
      "com.squareup.okio:okio@2.8.0 [lockfile]",
      "junit:junit@4.13.2 directa dev [lockfile]",
      "org.hamcrest:hamcrest-core@1.3 dev [lockfile]",
    ]);
  });

  it("sbt (%% con scalaVersion), deps.edn y project.clj", async () => {
    const r = await resolveProject(
      files({
        "scala/build.sbt": `scalaVersion := "2.13.10"\nlibraryDependencies ++= Seq(\n  "com.typesafe.akka" %% "akka-http" % "10.2.0",\n  "org.scalatest" %% "scalatest" % "3.2.0" % Test\n)\n`,
        "clj/deps.edn": `{:deps {org.clojure/clojure {:mvn/version "1.11.1"}\n        ring/ring-core {:mvn/version "1.9.0"}}\n :aliases {:test {:extra-deps {lambdaisland/kaocha {:mvn/version "1.0.0"}}}}}`,
        "lein/project.clj": `(defproject demo "0.1.0"\n  :dependencies [[org.clojure/clojure "1.10.0"] [cheshire "5.10.0"]]\n  :profiles {:dev {:dependencies [[midje "1.9.9"]]}})`,
      }),
      {},
    );
    expect(shape(r.dependencies)).toEqual([
      "cheshire:cheshire@5.10.0 directa [exact-pin]",
      "com.typesafe.akka:akka-http_2.13@10.2.0 directa [exact-pin]",
      "lambdaisland:kaocha@1.0.0 directa dev [exact-pin]",
      "midje:midje@1.9.9 directa dev [exact-pin]",
      "org.clojure:clojure@1.10.0 directa [exact-pin]",
      "org.clojure:clojure@1.11.1 directa [exact-pin]",
      "org.scalatest:scalatest_2.13@3.2.0 directa dev [exact-pin]",
      "ring:ring-core@1.9.0 directa [exact-pin]",
    ]);
  });
});

describe("Fase 5: transitivas con deps.dev", () => {
  const graphs: Record<string, ResolvedGraph> = {
    "com.squareup.okhttp3:okhttp@4.9.0": {
      nodes: [
        { name: "com.squareup.okhttp3:okhttp", version: "4.9.0" },
        { name: "com.squareup.okio:okio", version: "2.8.0" },
        { name: "org.jetbrains.kotlin:kotlin-stdlib", version: "1.4.10" },
      ],
      edges: [
        { from: 0, to: 1, requirement: "2.8.0" },
        { from: 0, to: 2, requirement: "1.4.10" },
        { from: 1, to: 2, requirement: "1.4.0" },
      ],
    },
    "junit:junit@4.13.2": {
      nodes: [
        { name: "junit:junit", version: "4.13.2" },
        { name: "org.hamcrest:hamcrest-core", version: "1.3" },
        { name: "org.jetbrains.kotlin:kotlin-stdlib", version: "1.9.0" },
      ],
      edges: [
        { from: 0, to: 1, requirement: "1.3" },
        { from: 0, to: 2, requirement: "1.9.0" },
      ],
    },
  };
  const graph: DependencyGraphSource = {
    dependencies: async (_e, n, v) => {
      if (n === "roto:roto") throw new Error("caído");
      return graphs[`${n}@${v}`] ?? null;
    },
  };
  const project = files({
    "build.gradle": `dependencies {\n  implementation 'com.squareup.okhttp3:okhttp:4.9.0'\n  implementation 'roto:roto:1.0'\n  testImplementation 'junit:junit:4.13.2'\n}\n`,
  });

  it("añade las transitivas con su cadena, quién las pide y resolución deps-dev", async () => {
    const r = await resolveProject(project, { graph });
    expect(shape(r.dependencies)).toEqual([
      "com.squareup.okhttp3:okhttp@4.9.0 directa [exact-pin]",
      "com.squareup.okio:okio@2.8.0 [deps-dev]",
      "junit:junit@4.13.2 directa dev [exact-pin]",
      "org.hamcrest:hamcrest-core@1.3 dev [deps-dev]",
      // Producción gana a desarrollo aunque la versión de junit sea más alta.
      "org.jetbrains.kotlin:kotlin-stdlib@1.4.10 [deps-dev]",
      "roto:roto@1.0 directa [exact-pin]",
    ]);
    const okio = r.dependencies.find((d) => d.name === "com.squareup.okio:okio")!;
    expect(okio).toMatchObject({
      path: ["com.squareup.okhttp3:okhttp", "com.squareup.okio:okio"],
      requiredBy: { name: "com.squareup.okhttp3:okhttp", range: "2.8.0" },
      sourceFile: "build.gradle",
    });
    expect(r.warnings.join()).toContain("deps.dev no respondió para 1");
    expect(r.warnings.join()).toContain("3 transitiva(s) obtenidas de deps.dev");
  });

  it("con lockfile no se consulta deps.dev", async () => {
    let calls = 0;
    const counting: DependencyGraphSource = { dependencies: async () => (calls++, null) };
    await resolveProject(
      files({
        "build.gradle": "dependencies { implementation 'a:b:1.0' }",
        "gradle.lockfile": "a:b:1.0=runtimeClasspath\n",
      }),
      { graph: counting },
    );
    expect(calls).toBe(0);
  });

  it("el escaneo marca deps.dev en las fuentes y da comandos de Gradle para la transitiva", async () => {
    const vuln: OsvVulnerability = {
      id: "GHSA-okio",
      summary: "okio",
      database_specific: { severity: "MODERATE" },
      affected: [
        {
          package: { name: "com.squareup.okio:okio", ecosystem: "Maven" },
          ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "3.4.0" }] }],
        },
      ],
    };
    const osv: VulnSource = {
      queryBatch: async (qs) => qs.map((q) => (q.name === "com.squareup.okio:okio" ? ["GHSA-okio"] : [])),
      getVulnerability: async () => vuln,
    };
    const report = await scanProject(
      project,
      { osv, graph, registry: { listVersions: async () => ["3.4.0"] } },
      { target: { name: "android", source: "upload" }, health: false },
    );
    expect(report.sourcesStatus.depsDev).toBe("partial");
    const f = report.findings[0]!;
    expect(f.dependency.resolution).toBe("deps-dev");
    expect(f.remediation!.snippet!.content).toContain('implementation("com.squareup.okio:okio:3.4.0")');
    expect(f.remediation!.commands.at(-1)!.command).toContain("dependencyInsight --dependency okio");
  });

  it("DepsDevClient interpreta la respuesta y devuelve null si no hay grafo", async () => {
    const client = new DepsDevClient({
      fetchImpl: fetchByUrl({
        "okhttp/versions/4.9.0:dependencies": {
          nodes: [
            {
              versionKey: { system: "MAVEN", name: "com.squareup.okhttp3:okhttp", version: "4.9.0" },
              relation: "SELF",
            },
            {
              versionKey: { system: "MAVEN", name: "com.squareup.okio:okio", version: "2.8.0" },
              relation: "DIRECT",
            },
          ],
          edges: [{ fromNode: 0, toNode: 1, requirement: "2.8.0" }],
        },
      }),
    });
    expect(await client.dependencies("Maven", "com.squareup.okhttp3:okhttp", "4.9.0")).toEqual({
      nodes: [
        { name: "com.squareup.okhttp3:okhttp", version: "4.9.0" },
        { name: "com.squareup.okio:okio", version: "2.8.0" },
      ],
      edges: [{ from: 0, to: 1, requirement: "2.8.0" }],
    });
    expect(await client.dependencies("Maven", "x:y", "1")).toBeNull();
    expect(await client.dependencies("NuGet", "x", "1")).toBeNull(); // deps.dev no resuelve NuGet
  });
});

describe("Fase 5: .NET (NuGet)", () => {
  it("csproj con versiones centrales en una carpeta superior, PrivateAssets y versión flotante", async () => {
    const r = await resolveProject(
      files({
        "Directory.Packages.props": `<Project><ItemGroup><PackageVersion Include="Newtonsoft.Json" Version="12.0.1" /></ItemGroup></Project>`,
        "src/Api/Api.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web">
  <ItemGroup>
    <PackageReference Include="Newtonsoft.Json" />
    <PackageReference Include="Serilog" Version="2.10.0" />
    <PackageReference Include="StyleCop.Analyzers" Version="1.1.118" PrivateAssets="all" />
    <PackageReference Include="Dapper">
      <Version>2.0.*</Version>
    </PackageReference>
  </ItemGroup>
</Project>`,
      }),
      {},
    );
    expect(shape(r.dependencies)).toEqual([
      "Dapper@? directa [unknown]",
      "Newtonsoft.Json@12.0.1 directa [exact-pin]",
      "Serilog@2.10.0 directa [exact-pin]",
      "StyleCop.Analyzers@1.1.118 directa dev [exact-pin]",
    ]);
    expect(r.warnings.join()).toContain("RestorePackagesWithLockFile");
  });

  it("packages.lock.json con grafo y packages.config", async () => {
    const r = await resolveProject(
      files({
        "App/App.csproj": `<Project><ItemGroup><PackageReference Include="Microsoft.AspNetCore.Authentication.JwtBearer" Version="6.0.0" /></ItemGroup></Project>`,
        "App/packages.lock.json": JSON.stringify({
          version: 1,
          dependencies: {
            "net6.0": {
              "Microsoft.AspNetCore.Authentication.JwtBearer": {
                type: "Direct",
                requested: "[6.0.0, )",
                resolved: "6.0.0",
                dependencies: { "Microsoft.IdentityModel.Protocols.OpenIdConnect": "6.10.0" },
              },
              "Microsoft.IdentityModel.Protocols.OpenIdConnect": { type: "Transitive", resolved: "6.10.0" },
              "Mi.Proyecto": { type: "Project" },
            },
          },
        }),
        "Legacy/packages.config": `<packages><package id="jQuery" version="1.7.1" /><package id="NUnit" version="3.0.0" developmentDependency="true" /></packages>`,
      }),
      {},
    );
    expect(shape(r.dependencies)).toEqual([
      "Microsoft.AspNetCore.Authentication.JwtBearer@6.0.0 directa [lockfile]",
      "Microsoft.IdentityModel.Protocols.OpenIdConnect@6.10.0 [lockfile]",
      "NUnit@3.0.0 directa dev [exact-pin]",
      "jQuery@1.7.1 directa [exact-pin]",
    ]);
    expect(r.dependencies.find((d) => d.name.includes("OpenIdConnect"))).toMatchObject({
      path: [
        "Microsoft.AspNetCore.Authentication.JwtBearer",
        "Microsoft.IdentityModel.Protocols.OpenIdConnect",
      ],
      requiredBy: { name: "Microsoft.AspNetCore.Authentication.JwtBearer", range: "6.10.0" },
    });
  });
});

describe("Fase 5: registros", () => {
  it("Maven Central (maven-metadata.xml)", async () => {
    const info = await ecosystemPlugin("Maven").registry!.packageInfo("com.squareup.okhttp3:okhttp", {
      fetchImpl: fetchByUrl({
        "maven2/com/squareup/okhttp3/okhttp/maven-metadata.xml":
          "<metadata><versioning><versions><version>4.9.0</version><version>4.9.1</version></versions></versioning></metadata>",
      }),
    });
    expect(info).toEqual({ versions: ["4.9.0", "4.9.1"], deprecated: {}, yanked: {} });
  });

  it("NuGet: páginas en línea y remotas, versiones retiradas del listado y deprecadas", async () => {
    const info = await ecosystemPlugin("NuGet").registry!.packageInfo("Mi.Paquete", {
      fetchImpl: fetchByUrl({
        "registration5-gz-semver2/mi.paquete/index.json": {
          items: [
            { items: [{ catalogEntry: { version: "1.0.0", listed: false } }] },
            { "@id": "https://api.nuget.org/v3/registration5-gz-semver2/mi.paquete/page/2.json" },
          ],
        },
        "mi.paquete/page/2.json": {
          items: [
            {
              catalogEntry: {
                version: "2.0.0+abc",
                deprecation: { reasons: ["Legacy"], alternatePackage: { id: "Otro.Paquete" } },
              },
            },
          ],
        },
      }),
    });
    expect(info).toEqual({
      versions: ["2.0.0"],
      deprecated: { "2.0.0": "Deprecado (Legacy); usa Otro.Paquete" },
      yanked: { "1.0.0": "retirada del listado de NuGet" },
    });
  });
});
