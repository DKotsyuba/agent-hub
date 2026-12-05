/** Explicit fixture-mode observations for the System collectors. */
export const diskFixture = {
  "schema_version": 1,
  "mount": "/",
  "total_bytes": 468000000000,
  "used_bytes": 218000000000,
  "scanned_at_ms": 1796500000000,
  "scanning": false,
  "scan_started_at_ms": null,
  "path": "/",
  "size_bytes": 198000000000,
  "files": 1900000,
  "children": [
    {
      "name": "projects",
      "path": "/home/user/projects",
      "size_bytes": 100300000000,
      "files": 1900000,
      "modified_at_ms": 1796499000000,
      "hidden": false,
      "has_children": true,
      "access": "ok"
    }
  ],
  "unreadable_bytes": 0
};

/** Projects the fixture hierarchy with the same hidden-entry filter as the collector. */
export function fixtureDiskTree(path: string, hidden: boolean, scannedAt: number | null) {
  const example = diskFixture.children[0];
  const home = { ...example, name: 'home', path: '/home', access: 'partial' };
  const user = { ...example, name: 'user', path: '/home/user' };
  const hierarchy = new Map([
    ['/', [home, { ...example, name: 'root', path: '/root', size_bytes: 4096, files: 0, has_children: false, access: 'denied' }]],
    [home.path, [user]],
    [user.path, [example]],
    [example.path, [
      { ...example, name: 'tmp', path: example.path + '/tmp', size_bytes: 27000000000, files: 612000, has_children: false },
      { ...example, name: '.cache', path: example.path + '/.cache', size_bytes: 3400000000, files: 2000, has_children: false, hidden: true },
    ]],
  ]);
  return { ...diskFixture, path, scanned_at_ms: scannedAt ?? diskFixture.scanned_at_ms,
    size_bytes: path === '/' ? diskFixture.size_bytes : example.size_bytes,
    unreadable_bytes: path === '/' ? 17000000 : 0,
    children: (hierarchy.get(path) ?? []).filter(entry => hidden || !entry.hidden) };
}

/** Docker fixture matching the version 1 collector shape. */
export const dockerFixture = {
  "schema_version": 1,
  "observed_at_ms": 1796500000000,
  "available": true,
  "error": null,
  "totals": {
    "containers_running": 13,
    "containers_stopped": 0,
    "memory_bytes": 3100000000,
    "images_bytes": 9570000000,
    "images_reclaimable_bytes": 5545000000,
    "volumes_bytes": 5923000000,
    "build_cache_bytes": 4666000000
  },
  "projects": [
    {
      "name": "traidl-clickhouse",
      "compose": true,
      "state": "running",
      "cpu_percent": 3.9,
      "memory_bytes": 1150000000,
      "volumes_bytes": 4361000000,
      "containers": [
        {
          "name": "traidl-clickhouse-clickhouse-1",
          "image": "clickhouse/clickhouse-server:25.8.12.129",
          "state": "running",
          "status": "Up 8 days",
          "health": null,
          "started_at_ms": 1795800000000,
          "cpu_percent": 3.9,
          "memory_bytes": 1150000000,
          "memory_limit_bytes": null
        }
      ]
    }
  ],
  "images": [
    {
      "reference": "node:24-slim",
      "id": "sha256:…",
      "size_bytes": 333000000,
      "created_at_ms": 1794000000000,
      "containers": 0
    }
  ],
  "volumes": [
    {
      "name": "traidl-qdrant_data",
      "project": "traidl-qdrant",
      "size_bytes": 1563000000,
      "containers": [
        "traidl-qdrant-qdrant-1"
      ]
    }
  ]
};
