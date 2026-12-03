//! Read-only Linux `/proc` sample for the Hub System tab.
//!
//! One request takes two samples a fixed window apart and reports per-process
//! CPU as a share of one core over that window (Activity Monitor style), plus
//! system-wide CPU, load, memory and counts. Nothing is executed: no `ps`, no
//! `top`, no shell. Processes that vanish between samples or deny a read are
//! skipped or reported with unknown fields; the output is bounded in rows and
//! command-line length.

use crate::contract::ReadError;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::Read,
    path::Path,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::watch;

/// Linux exports `/proc` times in USER_HZ ticks, a fixed ABI value of 100 on every supported architecture.
const USER_HZ: u64 = 100;
/// Interval between the two samples a CPU percentage is computed from.
const SAMPLE_WINDOW: Duration = Duration::from_millis(1000);
/// Most process directories scanned; a larger table is reported as truncated.
const SCAN_LIMIT: usize = 32_768;
/// Most process rows returned, highest CPU first, keeping the response under the frame budget.
const ROW_LIMIT: usize = 4096;
/// Longest returned command line, in characters.
const COMMAND_LIMIT: usize = 512;
/// Read budget for one small `/proc` text file.
const FILE_LIMIT: u64 = 256 * 1024;
/// Read budget for the local account database.
const PASSWD_LIMIT: u64 = 1024 * 1024;

/// Cumulative system CPU ticks from the aggregate `cpu` line of `/proc/stat`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct CpuTimes {
    /// Normal user time.
    pub user: u64,
    /// Niced user time.
    pub nice: u64,
    /// Kernel time.
    pub system: u64,
    /// Idle time.
    pub idle: u64,
    /// Idle time waiting for I/O.
    pub iowait: u64,
    /// Hardware interrupt time.
    pub irq: u64,
    /// Software interrupt time.
    pub softirq: u64,
    /// Time stolen by a hypervisor.
    pub steal: u64,
}

impl CpuTimes {
    /// Sum of all accounted states; guest time is already included in user time.
    fn total(&self) -> u64 {
        self.user
            + self.nice
            + self.system
            + self.idle
            + self.iowait
            + self.irq
            + self.softirq
            + self.steal
    }
}

/// System-wide facts from `/proc/stat`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct SystemStat {
    /// Aggregate CPU ticks.
    pub cpu: CpuTimes,
    /// Number of per-CPU lines, i.e. online logical CPUs.
    pub cpu_count: usize,
    /// Boot time in Unix seconds.
    pub boot_time_s: Option<u64>,
}

/// Parses `/proc/stat`; absent optional fields stay zero or unknown.
pub(crate) fn parse_system_stat(text: &str) -> Option<SystemStat> {
    let mut result = SystemStat::default();
    let mut aggregate = false;
    for line in text.lines() {
        let mut fields = line.split_ascii_whitespace();
        match fields.next() {
            Some("cpu") => {
                let values: Vec<u64> = fields.map_while(|value| value.parse().ok()).collect();
                if values.len() < 4 {
                    return None;
                }
                let at = |index: usize| values.get(index).copied().unwrap_or(0);
                result.cpu = CpuTimes {
                    user: at(0),
                    nice: at(1),
                    system: at(2),
                    idle: at(3),
                    iowait: at(4),
                    irq: at(5),
                    softirq: at(6),
                    steal: at(7),
                };
                aggregate = true;
            }
            Some(name)
                if name.starts_with("cpu") && name[3..].bytes().all(|b| b.is_ascii_digit()) =>
            {
                result.cpu_count += 1;
            }
            Some("btime") => {
                result.boot_time_s = fields.next().and_then(|value| value.parse().ok())
            }
            _ => {}
        }
    }
    aggregate.then_some(result)
}

/// The fields of `/proc/[pid]/stat` the monitor reports.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ProcessStat {
    /// Kernel command name, at most 15 bytes and possibly containing spaces or parentheses.
    pub comm: String,
    /// One-letter scheduler state.
    pub state: char,
    /// Parent process ID.
    pub ppid: u32,
    /// User-mode ticks.
    pub utime: u64,
    /// Kernel-mode ticks.
    pub stime: u64,
    /// Thread count.
    pub threads: u64,
    /// Start time in ticks after boot; with the PID it identifies one process incarnation.
    pub starttime: u64,
}

/// Parses `/proc/[pid]/stat`. The command name is delimited by the first `(` and the last `)`.
pub(crate) fn parse_process_stat(text: &str) -> Option<ProcessStat> {
    let open = text.find('(')?;
    let close = text.rfind(')')?;
    if close < open {
        return None;
    }
    let comm = text[open + 1..close].to_owned();
    // Field 3 (state) is index 0 after the command name; field N is index N - 3.
    let fields: Vec<&str> = text[close + 1..].split_ascii_whitespace().collect();
    let number = |field: usize| fields.get(field - 3)?.parse::<u64>().ok();
    let state = fields.first()?.chars().next()?;
    Some(ProcessStat {
        comm,
        state,
        ppid: u32::try_from(number(4)?).ok()?,
        utime: number(14)?,
        stime: number(15)?,
        threads: number(20)?,
        starttime: number(22)?,
    })
}

/// The fields of `/proc/[pid]/status` the monitor reports.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ProcessStatus {
    /// Real user ID.
    pub uid: Option<u32>,
    /// Resident set size in bytes; kernel threads report none.
    pub rss_bytes: Option<u64>,
}

/// Parses `/proc/[pid]/status`; a missing line leaves its field unknown.
pub(crate) fn parse_process_status(text: &str) -> ProcessStatus {
    let mut result = ProcessStatus::default();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("Uid:") {
            result.uid = rest
                .split_ascii_whitespace()
                .next()
                .and_then(|v| v.parse().ok());
        } else if let Some(rest) = line.strip_prefix("VmRSS:") {
            result.rss_bytes = kib(rest);
        }
    }
    result
}

/// Converts a `<n> kB` value to bytes.
fn kib(value: &str) -> Option<u64> {
    value
        .split_ascii_whitespace()
        .next()?
        .parse::<u64>()
        .ok()?
        .checked_mul(1024)
}

/// Memory facts from `/proc/meminfo`, in bytes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Memory {
    /// Installed usable memory.
    pub total: u64,
    /// Completely unused memory.
    pub free: u64,
    /// Memory available for new work without swapping.
    pub available: u64,
    /// Page cache plus reclaimable slab, excluding shared memory.
    pub cached: u64,
    /// Block device buffers.
    pub buffers: u64,
    /// Configured swap.
    pub swap_total: u64,
    /// Unused swap.
    pub swap_free: u64,
}

/// Parses `/proc/meminfo`. MemAvailable falls back to free plus caches on old kernels.
pub(crate) fn parse_meminfo(text: &str) -> Option<Memory> {
    let mut values = HashMap::new();
    for line in text.lines() {
        if let Some((key, value)) = line.split_once(':')
            && let Some(bytes) = kib(value)
        {
            values.insert(key, bytes);
        }
    }
    let get = |key: &str| values.get(key).copied().unwrap_or(0);
    let total = *values.get("MemTotal")?;
    let cached = (get("Cached") + get("SReclaimable")).saturating_sub(get("Shmem"));
    let free = get("MemFree");
    Some(Memory {
        total,
        free,
        available: values
            .get("MemAvailable")
            .copied()
            .unwrap_or(free + cached + get("Buffers"))
            .min(total),
        cached,
        buffers: get("Buffers"),
        swap_total: get("SwapTotal"),
        swap_free: get("SwapFree").min(get("SwapTotal")),
    })
}

/// Most real block-device mounts reported after the root filesystem.
const DISK_LIMIT: usize = 8;

/// Space on one mounted filesystem, in bytes, with `df` semantics.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DiskUsage {
    /// Mount point.
    pub mount_point: String,
    /// Size of all blocks (`f_blocks`).
    pub total: u64,
    /// Blocks in use (`f_blocks - f_bfree`), including those reserved for root.
    pub used: u64,
    /// Blocks free for ordinary users (`f_bavail`).
    pub available: u64,
}

/// Computes filesystem space from `statvfs` counters; a zero or oversized fragment size yields nothing.
pub(crate) fn disk_usage(
    mount_point: &str,
    blocks: u64,
    bfree: u64,
    bavail: u64,
    frsize: u64,
) -> Option<DiskUsage> {
    if frsize == 0 || frsize > 64 * 1024 {
        return None;
    }
    let scale = |count: u64| count.checked_mul(frsize);
    Some(DiskUsage {
        mount_point: mount_point.to_owned(),
        total: scale(blocks)?,
        used: scale(blocks.saturating_sub(bfree))?,
        available: scale(bavail)?,
    })
}

/// Block counts of one filesystem as `statvfs` reports them.
fn statvfs_blocks(path: &Path) -> Option<(u64, u64, u64, u64)> {
    // Kept separate from the math so the unit test needs no filesystem.
    let stat = rustix::fs::statvfs(path).ok()?;
    Some((stat.f_blocks, stat.f_bfree, stat.f_bavail, stat.f_frsize))
}

/// Lists the real block-device mounts of a `/proc/self/mounts` text, newest last, skipping virtual filesystems,
/// bind duplicates and anything outside `/dev`; malformed lines and octal escapes are skipped.
pub(crate) fn parse_mounts(text: &str) -> Vec<(String, String)> {
    let mut seen: Vec<&str> = Vec::new();
    let mut mounts = Vec::new();
    for line in text.lines() {
        let mut fields = line.split(' ');
        let (Some(device), Some(point), Some(kind)) = (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        if !device.starts_with("/dev/")
            || point.len() > 160
            || point.bytes().any(|b| b < 0x20 || b == 0x7f)
            || point.contains('\\')
            || matches!(
                kind,
                "tmpfs"
                    | "proc"
                    | "sysfs"
                    | "devtmpfs"
                    | "devpts"
                    | "cgroup"
                    | "cgroup2"
                    | "overlay"
                    | "squashfs"
                    | "fusectl"
                    | "mqueue"
                    | "hugetlbfs"
                    | "configfs"
                    | "debugfs"
                    | "tracefs"
                    | "securityfs"
                    | "pstore"
                    | "bpf"
                    | "efivarfs"
                    | "autofs"
                    | "nsfs"
                    | "rpc_pipefs"
                    | "binfmt_misc"
            )
        {
            continue;
        }
        // The same device is one filesystem: its first mount is kept and later ones (binds, subvolumes on a shared device) skipped.
        if seen.contains(&device) || mounts.len() >= DISK_LIMIT {
            continue;
        }
        seen.push(device);
        mounts.push((device.to_owned(), point.to_owned()));
    }
    mounts
}

/// Root filesystem space plus the other real mounts, largest first; unreadable mounts are skipped.
fn disks() -> (Option<DiskUsage>, Vec<DiskUsage>) {
    let mounts = read_text(Path::new("/proc/self/mounts"))
        .map(|text| parse_mounts(&text))
        .unwrap_or_default();
    let usage = |point: &str| {
        statvfs_blocks(Path::new(point)).and_then(|(b, f, a, s)| disk_usage(point, b, f, a, s))
    };
    let root = usage("/");
    let root_device = mounts
        .iter()
        .find(|(_, point)| point == "/")
        .map(|(device, _)| device.as_str());
    let mut others: Vec<DiskUsage> = mounts
        .iter()
        .filter(|(device, _)| Some(device.as_str()) != root_device)
        .filter_map(|(_, point)| usage(point))
        .collect();
    others.sort_by(|a, b| {
        b.total
            .cmp(&a.total)
            .then(a.mount_point.cmp(&b.mount_point))
    });
    (root, others)
}

/// One filesystem as a JSON value.
fn disk_json(disk: &DiskUsage) -> Value {
    json!({
        "mount_point": disk.mount_point,
        "total_bytes": disk.total,
        "used_bytes": disk.used,
        "available_bytes": disk.available,
    })
}

/// Parses the 1, 5 and 15 minute load averages from `/proc/loadavg`.
pub(crate) fn parse_loadavg(text: &str) -> Option<[f64; 3]> {
    let mut fields = text.split_ascii_whitespace();
    let mut next = || fields.next()?.parse::<f64>().ok().filter(|v| v.is_finite());
    Some([next()?, next()?, next()?])
}

/// Maps numeric user IDs to account names from an `/etc/passwd` text; malformed lines are skipped.
pub(crate) fn parse_passwd(text: &str) -> HashMap<u32, String> {
    let mut users = HashMap::new();
    for line in text.lines() {
        let mut fields = line.split(':');
        if let (Some(name), Some(_), Some(uid)) = (fields.next(), fields.next(), fields.next())
            && let Ok(uid) = uid.parse::<u32>()
            && !name.is_empty()
        {
            users.entry(uid).or_insert_with(|| name.to_owned());
        }
    }
    users
}

/// Converts NUL-separated argv bytes to one bounded display line; empty for kernel threads.
pub(crate) fn command_line(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    let joined: String = text
        .split('\0')
        .filter(|arg| !arg.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(COMMAND_LIMIT)
        .collect();
    let trimmed = joined.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

/// Share of one core used over the window, in percent; 200 means two full cores.
pub(crate) fn cpu_percent(ticks: u64, elapsed: Duration) -> f64 {
    let seconds = elapsed.as_secs_f64();
    if seconds <= 0.0 {
        return 0.0;
    }
    round2(ticks as f64 / USER_HZ as f64 / seconds * 100.0)
}

/// Splits the system-wide tick delta into percentages of all CPU capacity.
pub(crate) fn cpu_split(before: &CpuTimes, after: &CpuTimes) -> Value {
    let total = after.total().saturating_sub(before.total());
    let share = |a: u64, b: u64| {
        if total == 0 {
            0.0
        } else {
            round2(b.saturating_sub(a) as f64 / total as f64 * 100.0)
        }
    };
    json!({
        "user": share(before.user, after.user),
        "nice": share(before.nice, after.nice),
        "system": share(before.system, after.system),
        "idle": share(before.idle, after.idle),
        "iowait": share(before.iowait, after.iowait),
        "irq": share(before.irq, after.irq),
        "softirq": share(before.softirq, after.softirq),
        "steal": share(before.steal, after.steal),
    })
}

/// Rounds a percentage for a compact payload.
fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

/// Reads one small file with a hard byte budget.
fn read_bounded(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(limit)
        .read_to_end(&mut bytes)
        .ok()?;
    Some(bytes)
}

/// Reads one small text file with a hard byte budget.
fn read_text(path: &Path) -> Option<String> {
    read_bounded(path, FILE_LIMIT).map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

/// One sample of every readable process's CPU ticks keyed by PID.
struct Sample {
    /// Monotonic sample time.
    at: Instant,
    /// System CPU ticks, CPU count and boot time.
    system: SystemStat,
    /// PID to parsed stat line.
    processes: HashMap<u32, ProcessStat>,
    /// True when the scan stopped at its limit.
    truncated: bool,
}

/// Lists numeric `/proc` entries and parses each stat line; vanished processes are skipped.
fn sample(root: &Path) -> Result<Sample, ReadError> {
    let system = read_text(&root.join("stat"))
        .and_then(|text| parse_system_stat(&text))
        .ok_or_else(|| ReadError::unavailable("system_proc_unreadable"))?;
    let entries =
        std::fs::read_dir(root).map_err(|_| ReadError::unavailable("system_proc_unreadable"))?;
    let mut processes = HashMap::new();
    let mut truncated = false;
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<u32>().ok())
        else {
            continue;
        };
        if processes.len() >= SCAN_LIMIT {
            truncated = true;
            break;
        }
        if let Some(stat) =
            read_text(&entry.path().join("stat")).and_then(|text| parse_process_stat(&text))
        {
            processes.insert(pid, stat);
        }
    }
    Ok(Sample {
        at: Instant::now(),
        system,
        processes,
        truncated,
    })
}

/// Builds the full report from two samples; only the returned rows read status and cmdline.
fn report(
    root: &Path,
    passwd: &Path,
    first: &Sample,
    second: &Sample,
    wall_ms: u64,
) -> Result<Value, ReadError> {
    let system = &second.system;
    let memory = read_text(&root.join("meminfo"))
        .and_then(|text| parse_meminfo(&text))
        .ok_or_else(|| ReadError::unavailable("system_proc_unreadable"))?;
    let load = read_text(&root.join("loadavg")).and_then(|text| parse_loadavg(&text));
    let users = read_bounded(passwd, PASSWD_LIMIT)
        .map(|bytes| parse_passwd(&String::from_utf8_lossy(&bytes)))
        .unwrap_or_default();
    let (root_disk, other_disks) = disks();
    let elapsed = second.at.saturating_duration_since(first.at);
    let mut rows: Vec<(u32, &ProcessStat, f64)> = second
        .processes
        .iter()
        .map(|(pid, stat)| {
            let now = stat.utime + stat.stime;
            // A new incarnation (or a PID first seen in the second sample) ran only inside the window.
            let before = first
                .processes
                .get(pid)
                .filter(|old| old.starttime == stat.starttime)
                .map_or(0, |old| old.utime + old.stime);
            (*pid, stat, cpu_percent(now.saturating_sub(before), elapsed))
        })
        .collect();
    let thread_count: u64 = rows.iter().map(|(_, stat, _)| stat.threads).sum();
    let process_count = rows.len();
    rows.sort_by(|a, b| b.2.total_cmp(&a.2).then(a.0.cmp(&b.0)));
    let truncated = second.truncated || rows.len() > ROW_LIMIT;
    rows.truncate(ROW_LIMIT);
    let boot_ms = system.boot_time_s.map(|s| s.saturating_mul(1000));
    let processes: Vec<Value> = rows
        .into_iter()
        .map(|(pid, stat, cpu)| {
            let dir = root.join(pid.to_string());
            let status = read_text(&dir.join("status"))
                .map(|text| parse_process_status(&text))
                .unwrap_or_default();
            let command = read_bounded(&dir.join("cmdline"), 4 * COMMAND_LIMIT as u64)
                .and_then(|bytes| command_line(&bytes));
            json!({
                "pid": pid,
                "ppid": stat.ppid,
                "uid": status.uid,
                "user": status.uid.and_then(|uid| users.get(&uid)),
                "comm": stat.comm,
                "command_line": command,
                "state": stat.state.to_string(),
                "threads": stat.threads,
                "rss_bytes": status.rss_bytes,
                "cpu_percent": cpu,
                "cpu_time_ms": (stat.utime + stat.stime).saturating_mul(1000) / USER_HZ,
                "started_at_ms": boot_ms.map(|boot| boot + stat.starttime.saturating_mul(1000) / USER_HZ),
            })
        })
        .collect();
    Ok(json!({
        "version": 1,
        "sampled_at_ms": wall_ms,
        "interval_ms": u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
        "boot_time_ms": boot_ms,
        "cpu_count": system.cpu_count.max(1),
        "cpu": cpu_split(&first.system.cpu, &system.cpu),
        "load": load,
        "memory": {
            "total_bytes": memory.total,
            "free_bytes": memory.free,
            "available_bytes": memory.available,
            "cached_bytes": memory.cached,
            "buffers_bytes": memory.buffers,
            "swap_total_bytes": memory.swap_total,
            "swap_free_bytes": memory.swap_free,
        },
        "disk": root_disk.as_ref().map(disk_json),
        "disks": other_disks.iter().map(disk_json).collect::<Vec<_>>(),
        "process_count": process_count,
        "thread_count": thread_count,
        "complete": !truncated,
        "processes": processes,
    }))
}

/// Answers `system.processes` with an empty parameter object; other platforms are incompatible.
pub(crate) async fn read(
    params: &Value,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Value, ReadError> {
    if !params.as_object().is_some_and(|params| params.is_empty()) {
        return Err(ReadError::invalid("system_params"));
    }
    if !cfg!(target_os = "linux") {
        return Err(ReadError::incompatible("system_unsupported"));
    }
    sample_window(Path::new("/proc"), Path::new("/etc/passwd"), cancel).await
}

/// Takes two cancellable samples one window apart on the blocking pool.
async fn sample_window(
    root: &Path,
    passwd: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Value, ReadError> {
    let blocking = |root: std::path::PathBuf| tokio::task::spawn_blocking(move || sample(&root));
    let first = tokio::select! {
        biased;
        _ = cancel.changed() => return Err(ReadError::unavailable("cancelled")),
        joined = blocking(root.to_path_buf()) => joined.map_err(|_| ReadError::unavailable("system_sample"))??,
    };
    tokio::select! {
        biased;
        _ = cancel.changed() => return Err(ReadError::unavailable("cancelled")),
        () = tokio::time::sleep(SAMPLE_WINDOW) => {}
    }
    let (root, passwd) = (root.to_path_buf(), passwd.to_path_buf());
    let task = tokio::task::spawn_blocking(move || {
        let second = sample(&root)?;
        let wall_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
            .try_into()
            .unwrap_or(u64::MAX);
        report(&root, &passwd, &first, &second, wall_ms)
    });
    tokio::select! {
        biased;
        _ = cancel.changed() => Err(ReadError::unavailable("cancelled")),
        joined = task => joined.map_err(|_| ReadError::unavailable("system_sample"))?,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STAT: &str = "1739106 (tmux: srv) (x)) S 1739105 1739105 1739105 0 -1 4194304 88 0 0 0 250 50 0 0 20 0 7 0 274410554 5971968 448 18446744073709551615";

    /// The command name may contain spaces and parentheses; numeric fields follow the last `)`.
    #[test]
    fn process_stat_fields_follow_the_last_parenthesis() {
        let stat = parse_process_stat(STAT).unwrap();
        assert_eq!(stat.comm, "tmux: srv) (x)");
        assert_eq!(stat.state, 'S');
        assert_eq!(stat.ppid, 1_739_105);
        assert_eq!((stat.utime, stat.stime), (250, 50));
        assert_eq!(stat.threads, 7);
        assert_eq!(stat.starttime, 274_410_554);
        assert_eq!(parse_process_stat("12 (short) S 1 2"), None);
        assert_eq!(parse_process_stat("garbage"), None);
    }

    /// Status supplies the real UID and resident memory; kernel threads have no VmRSS.
    #[test]
    fn process_status_reads_uid_and_rss() {
        let text = "Name:\tnode\nUid:\t1000\t1001\t1000\t1000\nVmRSS:\t    2336 kB\nThreads:\t9\n";
        assert_eq!(
            parse_process_status(text),
            ProcessStatus {
                uid: Some(1000),
                rss_bytes: Some(2336 * 1024)
            }
        );
        assert_eq!(
            parse_process_status("Name:\tkworker/0:1\nUid:\t0\t0\t0\t0\n").rss_bytes,
            None
        );
    }

    /// The aggregate line, per-CPU lines and boot time come from /proc/stat.
    #[test]
    fn system_stat_reads_cpu_ticks_count_and_boot_time() {
        let text = "cpu  100 5 50 800 20 0 5 0 0 0\ncpu0 50 2 25 400 10 0 2 0 0 0\ncpu1 50 3 25 400 10 0 3 0 0 0\nintr 1 2\nbtime 1793551695\ncpufreq x\n";
        let stat = parse_system_stat(text).unwrap();
        assert_eq!(stat.cpu_count, 2);
        assert_eq!(stat.boot_time_s, Some(1_793_551_695));
        assert_eq!(stat.cpu.total(), 980);
        assert_eq!(parse_system_stat("intr 1\n"), None);
    }

    /// Per-process CPU is a share of one core; system CPU is a share of all capacity.
    #[test]
    fn cpu_percentages_use_the_sample_window() {
        assert_eq!(cpu_percent(50, Duration::from_millis(1000)), 50.0);
        assert_eq!(cpu_percent(300, Duration::from_millis(1500)), 200.0);
        assert_eq!(cpu_percent(7, Duration::ZERO), 0.0);
        let before = CpuTimes {
            user: 100,
            system: 50,
            idle: 850,
            ..CpuTimes::default()
        };
        let after = CpuTimes {
            user: 130,
            system: 60,
            idle: 910,
            ..before
        };
        let split = cpu_split(&before, &after);
        assert_eq!(split["user"], 30.0);
        assert_eq!(split["system"], 10.0);
        assert_eq!(split["idle"], 60.0);
        assert_eq!(cpu_split(&before, &before)["idle"], 0.0);
    }

    /// Memory values convert from kB and exclude shared memory from the cache.
    #[test]
    fn meminfo_reports_bytes_and_cache() {
        let text = "MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 600 kB\nBuffers: 10 kB\nCached: 400 kB\nSReclaimable: 50 kB\nShmem: 30 kB\nSwapTotal: 200 kB\nSwapFree: 150 kB\n";
        let memory = parse_meminfo(text).unwrap();
        assert_eq!(memory.total, 1000 * 1024);
        assert_eq!(memory.available, 600 * 1024);
        assert_eq!(memory.cached, 420 * 1024);
        assert_eq!(memory.swap_total - memory.swap_free, 50 * 1024);
        assert_eq!(
            parse_meminfo("MemTotal: 1000 kB\nMemFree: 100 kB\nCached: 200 kB\n")
                .unwrap()
                .available,
            300 * 1024
        );
        assert_eq!(parse_meminfo("MemFree: 1 kB\n"), None);
    }

    /// Load averages, account names and command lines tolerate malformed input.
    #[test]
    fn loadavg_passwd_and_command_lines_are_bounded() {
        assert_eq!(
            parse_loadavg("0.83 0.91 0.86 2/4442 1739110\n"),
            Some([0.83, 0.91, 0.86])
        );
        assert_eq!(parse_loadavg("0.83 x"), None);
        let users = parse_passwd(
            "root:x:0:0::/root:/bin/sh\nbroken\npluto:x:1000:1000::/home/pluto:/bin/bash\n:x:5:5\n",
        );
        assert_eq!(users.get(&0).map(String::as_str), Some("root"));
        assert_eq!(users.get(&1000).map(String::as_str), Some("pluto"));
        assert_eq!(users.len(), 2);
        assert_eq!(
            command_line(b"node\0/srv/hub/server.js\0--port\x009000\0\0").as_deref(),
            Some("node /srv/hub/server.js --port 9000")
        );
        assert_eq!(command_line(b""), None);
        assert_eq!(command_line(b"a\nb").as_deref(), Some("a b"));
        assert_eq!(
            command_line("я".repeat(2000).as_bytes())
                .unwrap()
                .chars()
                .count(),
            COMMAND_LIMIT
        );
    }

    /// Disk space follows `df`: used excludes free blocks, available is what ordinary users get.
    #[test]
    fn disk_usage_follows_df() {
        let disk = disk_usage("/", 1000, 400, 350, 4096).unwrap();
        assert_eq!(disk.total, 1000 * 4096);
        assert_eq!(disk.used, 600 * 4096);
        assert_eq!(disk.available, 350 * 4096);
        assert_eq!(disk_usage("/", 1000, 0, 0, 0), None);
        assert_eq!(disk_usage("/", u64::MAX, 0, 0, 64 * 1024), None);
        assert_eq!(disk_usage("/", 10, 20, 0, 4096).unwrap().used, 0);
    }

    /// Only real block devices are listed once each, bounded in count.
    #[test]
    fn mounts_keep_real_block_devices() {
        let text = "sysfs /sys sysfs rw 0 0\n/dev/nvme0n1p2 / ext4 rw,relatime 0 0\nproc /proc proc rw 0 0\n/dev/nvme0n1p2 /home ext4 rw 0 0\noverlay /var/lib/docker/overlay2/x/merged overlay rw,lowerdir=/a\\040b,upperdir=/c 0 0\ntmpfs /run tmpfs rw 0 0\n/dev/mapper/data /srv/mnt/data btrfs rw 0 0\n/dev/sdc1 /mnt/big squashfs ro 0 0\n/dev/sdd1 /mnt/x xfs rw 0 0\nbroken\nnone /swap none rw 0 0\n";
        let mounts = parse_mounts(text);
        assert_eq!(
            mounts,
            vec![
                ("/dev/nvme0n1p2".to_owned(), "/".to_owned()),
                ("/dev/mapper/data".to_owned(), "/srv/mnt/data".to_owned()),
                ("/dev/sdd1".to_owned(), "/mnt/x".to_owned()),
            ]
        );
        let many: String = (0..20)
            .map(|i| format!("/dev/vd{i} /v{i} xfs rw 0 0\n/dev/vd{i} /w{i} xfs rw 0 0\n"))
            .collect();
        let all = parse_mounts(&many);
        assert_eq!(all.len(), DISK_LIMIT);
        assert!(all.iter().all(|(_, point)| point.starts_with("/v")));
    }

    /// The live sample finds this test process and reports bounded totals.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn live_sample_reports_this_process() {
        let (_tx, mut cancel) = watch::channel(false);
        let value = sample_window(Path::new("/proc"), Path::new("/etc/passwd"), &mut cancel)
            .await
            .unwrap();
        assert_eq!(value["version"], 1);
        assert!(value["interval_ms"].as_u64().unwrap() >= 900);
        assert!(value["memory"]["total_bytes"].as_u64().unwrap() > 0);
        assert!(value["disk"]["mount_point"] == "/");
        let root = value["disk"].as_object().unwrap();
        assert!(root["total_bytes"].as_u64().unwrap() > 0);
        assert!(
            root["used_bytes"].as_u64().unwrap() + root["available_bytes"].as_u64().unwrap()
                <= root["total_bytes"].as_u64().unwrap()
        );
        let own = std::process::id();
        let row = value["processes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["pid"] == own)
            .expect("own process row");
        assert!(row["threads"].as_u64().unwrap() >= 1);
        assert!(row["started_at_ms"].as_u64().is_some());
        assert_eq!(
            read(&json!({"x":1}), &mut cancel).await.unwrap_err().code,
            "system_params"
        );
    }
}
