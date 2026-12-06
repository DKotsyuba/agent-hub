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
      "path": "/srv/user/projects",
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
  const home = { ...example, name: 'srv', path: '/srv', access: 'partial' };
  const user = { ...example, name: 'user', path: '/srv/user' };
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

/** Docker fixture matching the version 1 collector shape: running and stopped containers, in-use and free images and volumes, a build cache. */
export const dockerFixture = {
  "schema_version": 1,
  "observed_at_ms": 1796500000000,
  "available": true,
  "error": null,
  "totals": {
    "containers_running": 2,
    "containers_stopped": 1,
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
          "id": "1f0c3a9d5b7e2468ace02468ace13579bdf02468ace13579bdf0123456789abc",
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
    },
    {
      "name": "traidl-qdrant",
      "compose": true,
      "state": "running",
      "cpu_percent": 0.4,
      "memory_bytes": 1950000000,
      "volumes_bytes": 1563000000,
      "containers": [
        {
          "id": "2a1d4b6c8e0f13579bdf13579bdf2468ace02468ace13579bdf0123456789abd",
          "name": "traidl-qdrant-qdrant-1",
          "image": "qdrant/qdrant:v1.15",
          "state": "running",
          "status": "Up 3 days",
          "health": "healthy",
          "started_at_ms": 1796200000000,
          "cpu_percent": 0.4,
          "memory_bytes": 1950000000,
          "memory_limit_bytes": null
        },
        {
          "id": "3b2e5c7d9f1024680bdf24680bdf3579ace13579ace02468bdf0123456789abe",
          "name": "traidl-qdrant-migrate-1",
          "image": "qdrant/qdrant:v1.15",
          "state": "exited",
          "status": "Exited (0) 3 days ago",
          "health": null,
          "started_at_ms": null,
          "cpu_percent": null,
          "memory_bytes": null,
          "memory_limit_bytes": null
        }
      ]
    }
  ],
  "images": [
    {
      "reference": "node:24-slim",
      "id": "sha256:aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44",
      "size_bytes": 333000000,
      "created_at_ms": 1794000000000,
      "containers": 0,
      "tags": ["node:24-slim", "node:24"],
      "in_use_by": []
    },
    {
      "reference": "node:24",
      "id": "sha256:aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44",
      "size_bytes": 333000000,
      "created_at_ms": 1794000000000,
      "containers": 0,
      "tags": ["node:24-slim", "node:24"],
      "in_use_by": []
    },
    {
      "reference": "clickhouse/clickhouse-server:25.8.12.129",
      "id": "sha256:bb22cc33dd44ee55ff66aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44ee55",
      "size_bytes": 1020000000,
      "created_at_ms": 1795000000000,
      "containers": 1,
      "tags": ["clickhouse/clickhouse-server:25.8.12.129"],
      "in_use_by": ["traidl-clickhouse-clickhouse-1"]
    },
    {
      "reference": "qdrant/qdrant:v1.15",
      "id": "sha256:cc33dd44ee55ff66aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44ee55ff66",
      "size_bytes": 190000000,
      "created_at_ms": 1795100000000,
      "containers": 2,
      "tags": ["qdrant/qdrant:v1.15"],
      "in_use_by": ["traidl-qdrant-qdrant-1", "traidl-qdrant-migrate-1"]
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
    },
    {
      "name": "old-experiment_cache",
      "project": null,
      "size_bytes": 220000000,
      "containers": []
    }
  ],
  "build_cache": {
    "total_bytes": 4666000000,
    "reclaimable_bytes": 3900000000,
    "entries": [
      {
        "id": "x7k2m4n9p0q1r2s3t4u5v6w7x",
        "type": "regular",
        "description": "RUN npm ci --omit=dev",
        "size_bytes": 1200000000,
        "in_use": false,
        "shared": false,
        "last_used_at_ms": 1796000000000
      },
      {
        "id": "y8l3n5o0q1r2s3t4u5v6w7x8y",
        "type": "source.local",
        "description": "[internal] load build context",
        "size_bytes": 410000000,
        "in_use": true,
        "shared": true,
        "last_used_at_ms": null
      }
    ]
  }
};
