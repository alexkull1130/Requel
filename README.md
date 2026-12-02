## Requel 2.0

[![CI](https://github.com/rreganjr/Requel/actions/workflows/ci.yml/badge.svg)](https://github.com/rreganjr/Requel/actions/workflows/ci.yml)
[![Coverage](https://codecov.io/gh/rreganjr/Requel/branch/master/graph/badge.svg)](https://codecov.io/gh/rreganjr/Requel)
[![License](https://img.shields.io/github/license/rreganjr/Requel)](LICENSE)
[![Release](https://img.shields.io/github/v/release/rreganjr/Requel)](https://github.com/rreganjr/Requel/releases)
[![Last commit](https://img.shields.io/github/last-commit/rreganjr/Requel)](https://github.com/rreganjr/Requel/commits/master)
[![Docker Pulls](https://img.shields.io/docker/pulls/rreganjr/requel)](https://hub.docker.com/r/rreganjr/requel)
[![Java](https://img.shields.io/badge/Java-17-007396?logo=openjdk)](https://openjdk.org/projects/jdk/17/)
[![Spring Boot](https://img.shields.io/badge/Spring%20Boot-3.5-6DB33F?logo=springboot)](https://spring.io/projects/spring-boot)
[![Angular](https://img.shields.io/badge/Angular-21-DD0031?logo=angular)](https://angular.dev/)

Requel is a web-based requirements management system that supports collaboration among all
stakeholders and provides automated assistance to validate requirements and suggest improvements.
It models requirements as goals, stories, actors, scenarios, and use-cases with an IBIS-style
annotation and discussion layer for negotiating issues and tracking decisions.

**[User guide](https://rreganjr.github.io/Requel/guide/)**: how to use Requel 2.0, with
screenshots. **[Website](https://rreganjr.github.io/Requel/)**: an overview and the published
project schema.

For background on what requirements engineering is and why it matters, see the
[Thesis Document](https://github.com/rreganjr/Requel/raw/master/doc/archive/2009-thesis/ThesisFinalColor.pdf)
(Harvard ALM, 2009). The [Requel 1.0 user guide](https://github.com/rreganjr/Requel/raw/master/doc/archive/2009-thesis/UserGuide.pdf)
(2009) describes the same concepts with the 1.0 screens.

An example project file that can be imported:
[Requel.xml](https://raw.githubusercontent.com/rreganjr/Requel/master/doc/samples/Requel.xml)

---

### What's new in 2.0 (2026)

- **A new web UI.** The Echo2 server-side UI is replaced by an Angular single-page app, bundled
  into the same jar, with live refresh when other people or the assistants change something.
- **An API.** Everything the UI does goes through `POST /api/commands/{type}` and `GET /api/...`,
  with personal API tokens for scripts.
- **AI requirements review.** Assistants review goals, stories, use cases and scenarios and
  raise issues you can discuss and resolve. Use OpenAI, Anthropic, Gemini or a local model
  (Ollama); projects can write their own review definitions. See
  [AI assistant setup](doc/guides/AI_ASSISTANT_SETUP.md).
- **MCP server and `requel-cli`.** AI clients (Claude, VS Code and others) can read and edit a
  project over MCP with OAuth sign-in; the CLI does the same from a terminal.
- **Stakeholder permissions that hang together.** Permissions granted together are shown
  together, deletes that remove owned items are explained, and granting needs Grant.
- **Also:** tags, report generators, project delete, links from entities to their sources
  (tickets, documents), actors on stories, and an audit log of every command.

---

### Running Requel

The quickest way is Docker Compose:

```bash
curl -fsSLO https://raw.githubusercontent.com/rreganjr/Requel/v2.0.3/docker-compose.yml
echo "REQUEL_JWT_SECRET=$(openssl rand -base64 48)" > .env
docker compose up -d
```

The first start takes a few minutes while the dictionary loads. Then open
http://localhost:8080/, log in as **admin** / **admin** and change the password.

[Installing and running Requel](doc/guides/INSTALL.md) covers Compose, plain Docker and the
jar, upgrading from 1.x, every setting, and what to check before anyone else can reach it.
Docker images: https://hub.docker.com/r/rreganjr/requel/

---

### Building from source

#### Prerequisites

- **JDK 17** (the enforcer requires 17 or newer).
- **Maven 3.6.3+**.
- **A Maven toolchains file** at `~/.m2/toolchains.xml` with a JDK 17 entry. The root pom runs
  `maven-toolchains-plugin`, and without a matching entry every build fails in `validate`
  ("Cannot find matching toolchain"). See [Maven toolchains](doc/guides/MAVEN_TOOLCHAINS.md).
  A minimal one:

  ```xml
  <toolchains>
    <toolchain>
      <type>jdk</type>
      <provides><version>17</version><vendor>any</vendor></provides>
      <configuration><jdkHome>/path/to/jdk-17</jdkHome></configuration>
    </toolchain>
  </toolchains>
  ```

- **Network access to github.com** for the first build: it downloads the NLP data jar from this
  repository's GitHub Releases and caches it in `~/.m2` (see [NLP data](doc/guides/NLP_DATA.md)).
- **Node 22+ and npm** only to run the Angular dev server, lint or unit tests by hand. The Maven
  build downloads its own Node (v22) into `modules/requel-app/target/` for the bundled UI.
- **MySQL 8.4** to run the app. The tests use an in-memory H2 database and don't need it.
- **Docker** only for the `docker-image` profile.

#### Build

Run from the repository root:

```bash
# Full build (Java + Angular), skipping tests
mvn -pl modules/requel-app -am package -DskipTests

# Java only (fast iteration, skips the Angular build and reuses any existing dist)
mvn -pl modules/requel-app -am package -DskipAngularBuild=true -DskipTests

# Command-line client (requel-cli)
mvn -pl modules/requel-cli -am package -DskipTests

# Docker image, tagged rreganjr/requel:<version>
mvn -pl modules/requel-app -am package -Pdocker-image -DskipTests
```

The app is `modules/requel-app/target/requel-app-<version>.jar` and the CLI is
`modules/requel-cli/target/requel-cli-<version>.jar`.

#### Tests

What CI runs:

```bash
# Java unit and integration tests, plus the Angular bundle (about 25–30 minutes)
mvn -pl modules/requel-app,modules/requel-cli -am verify

# Angular lint and unit tests (Vitest)
cd requel-angular && npm ci && npm run lint && npm test -- --no-watch
```

Playwright end-to-end tests are in `requel-angular/e2e` (`npm run e2e`). They need a running
server with the `dev` profile.

#### Running a local build

Start MySQL first. By default the app connects to `localhost:3306` as `root` / `password` and
creates the `requel` database. Change that with `SPRING_DATASOURCE_URL`,
`SPRING_DATASOURCE_USERNAME` and `SPRING_DATASOURCE_PASSWORD`. Then:

```bash
java -Xmx2g -jar modules/requel-app/target/requel-app-<version>.jar --spring.profiles.active=dev
```

Open http://localhost:8080/ and log in as **admin** / **admin**. Without `dev`, set
`REQUEL_JWT_SECRET` as shown above.

To work on the UI with live reload, keep the server running and start the Angular dev server.
It proxies `/api` to port 8080:

```bash
cd requel-angular && npm install && npm start   # http://localhost:4200/
```

The `dev` profile ([`application-dev.properties`](modules/requel-app/src/main/resources/application-dev.properties))
allows CORS from the dev server, seeds local OAuth clients and turns on the reset endpoints the
e2e tests use. Never run a reachable server with `dev`: those reset endpoints are
unauthenticated. To turn on AI review locally, add a provider profile, such as
`--spring.profiles.active=dev,ai-anthropic` with `REQUEL_AI_API_KEY` set. See
[AI assistant setup](doc/guides/AI_ASSISTANT_SETUP.md).

---

### Database migrations

Flyway applies the migrations in
[`modules/requel-app/src/main/resources/db/migration`](modules/requel-app/src/main/resources/db/migration)
on startup. A fresh database needs nothing extra. A 1.2 database is migrated in place; a 1.0 or
1.1 database is refused, and its projects move by XML export and import
([Upgrading](doc/guides/INSTALL.md#upgrading)).

---

### Version history

#### 2.0 (2026) — Angular SPA, CQRS API

Complete replacement of the Echo2 server-side UI with an Angular SPA backed by a CQRS API,
plus AI requirements review, an MCP server and `requel-cli`. The Angular build is bundled into
the JAR by Maven so the deployment model is unchanged: one JAR, one database.

#### 1.2 (2025) — Java 17, Spring Boot 3

Modernized the original 2009 codebase to run on a current Java stack without changing the
application behavior or UI. Migrated from Java 8 / Spring 4 / Hibernate 4 / Tomcat WAR to
Java 17 / Spring Boot 3.3 / Hibernate 6 / embedded Tomcat JAR. Introduced Flyway for schema
management. The Echo2 UI was retained unchanged.

#### 1.0 (2009) — Original Harvard ALM thesis release

Requel was developed as a Harvard Extension School ALM thesis project. It ran as a Java EE WAR
on Tomcat with an Echo2 Ajax UI, MySQL for persistence, and Stanford CoreNLP / OpenNLP for the
automated requirements analysis features (glossary term extraction, ambiguity detection). The
thesis document and user guide from this release are still included in `doc/`.
