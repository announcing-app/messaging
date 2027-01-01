declare namespace Cloudflare {
  interface Env {
    PROBE: DurableObjectNamespace<import('./fixtures/probe.ts').Probe>
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[]
  }
}
