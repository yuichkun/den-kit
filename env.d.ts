/// <reference types="vite/client" />
declare module 'virtual:kit-modules' {
  const registry: Record<string, unknown>;
  export default registry;
}
declare module 'virtual:kit-runtime' {
  const runtime: string;
  export default runtime;
}
declare module 'virtual:kit-bridge' {
  const bridge: { bridge: boolean; port: number };
  export default bridge;
}
declare module 'virtual:kit-workspace' {
  const factory:
    | import('./src/host/workspace.ts').PodFactory
    | import('./src/host/index.ts').Absent;
  export default factory;
}
declare module 'virtual:kit-host-audio' {
  const audio: import('./src/host/index.ts').HostAudio | null;
  export default audio;
}
declare module 'virtual:kit-types' {
  const snapshot: import('./src/sound/compile/type-project.ts').TypeFiles;
  export default snapshot;
}
declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<object, object, unknown>;
  export default component;
}
