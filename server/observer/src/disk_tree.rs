//! Bounded descriptor-relative scan of the Linux root filesystem.

use rustix::fd::OwnedFd;
use rustix::fs::{
    AtFlags, Dir, FileType, Mode, OFlags, ResolveFlags, Stat, fstat, fstatvfs, open, openat2,
    statat,
};
use rustix::io::Errno;
use serde::Serialize;
use std::{
    collections::HashSet,
    ffi::CStr,
    io,
    path::Path,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const STORED_DEPTH: usize = 8;
const STORED_PER_DEPTH: [usize; STORED_DEPTH] =
    [256, 1_000, 1_200, 1_300, 1_300, 1_200, 1_000, 743];
const STORED_PER_DIR: usize = 256;
const WALK_DEPTH: usize = 128;
const HARD_LINK_LIMIT: usize = 1_000_000;
const DIR_FLAGS: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

/// Coverage of a directory's allocated bytes and descendants.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Access {
    Ok,
    Denied,
    Partial,
}

/// A directory summary. Direct file sizes contribute to totals without taking a node slot.
#[derive(Serialize)]
struct Node {
    name: String,
    size_bytes: u64,
    files: u64,
    modified_at_ms: i64,
    access: Access,
    unreadable_bytes: u64,
    children: Vec<Node>,
}

impl Node {
    /// Seeds a directory total from its inode and modification date.
    fn new(name: &str, stat: &Stat) -> Self {
        Self {
            name: name.into(),
            size_bytes: allocated(stat),
            files: 0,
            modified_at_ms: stat
                .st_mtime
                .saturating_mul(1_000)
                .saturating_add(stat.st_mtime_nsec as i64 / 1_000_000),
            access: Access::Ok,
            unreadable_bytes: 0,
            children: Vec::new(),
        }
    }

    /// Retains only known bytes when a directory cannot be opened.
    fn inaccessible(&mut self, error: Errno) {
        self.access = if matches!(error, Errno::ACCESS | Errno::PERM) {
            Access::Denied
        } else {
            Access::Partial
        };
        self.unreadable_bytes = self.size_bytes;
    }

    /// Aggregates coverage even for an omitted child.
    fn add(&mut self, child: &Self) {
        self.size_bytes = self.size_bytes.saturating_add(child.size_bytes);
        self.files = self.files.saturating_add(child.files);
        self.unreadable_bytes = self.unreadable_bytes.saturating_add(child.unreadable_bytes);
        if child.access != Access::Ok {
            self.access = Access::Partial;
        }
    }
}

/// A complete worker result, published only after the walk finishes.
#[derive(Serialize)]
struct Snapshot {
    schema_version: u8,
    total_bytes: u64,
    used_bytes: u64,
    scanned_at_ms: u128,
    root: Node,
}

/// Shared traversal budgets and inode identities for one scan.
struct Walk {
    device: u64,
    deadline: Instant,
    entries: usize,
    slots: [usize; STORED_DEPTH],
    links: HashSet<u64>,
}

/// Returns physical allocation in bytes, including directory and symlink inodes.
fn allocated(stat: &Stat) -> u64 {
    u64::try_from(stat.st_blocks)
        .unwrap_or(0)
        .saturating_mul(512)
}

/// Opens a child directory within the root mount, rejecting symlinks and mount crossings.
fn open_child(parent: &OwnedFd, name: &CStr) -> rustix::io::Result<OwnedFd> {
    openat2(
        parent,
        name,
        DIR_FLAGS,
        Mode::empty(),
        ResolveFlags::NO_XDEV | ResolveFlags::NO_SYMLINKS,
    )
}

impl Walk {
    /// Applies a wall-clock budget and yields periodically during metadata sweeps.
    fn tick(&mut self) -> io::Result<()> {
        self.entries += 1;
        if self.entries.is_multiple_of(256) {
            thread::sleep(Duration::from_millis(5));
        }
        if Instant::now() >= self.deadline {
            return Err(io::Error::from(io::ErrorKind::TimedOut));
        }
        Ok(())
    }

    /// Walks a directory from its pinned descriptor and retains only bounded directory summaries.
    fn directory(
        &mut self,
        fd: OwnedFd,
        mut node: Node,
        depth: usize,
        retain: bool,
    ) -> io::Result<Node> {
        if depth >= WALK_DEPTH {
            node.access = Access::Partial;
            node.unreadable_bytes = node.size_bytes;
            return Ok(node);
        }
        let entries = match Dir::read_from(&fd) {
            Ok(entries) => entries,
            Err(error) => {
                node.inaccessible(error);
                return Ok(node);
            }
        };
        for entry in entries {
            self.tick()?;
            let Ok(entry) = entry else {
                node.access = Access::Partial;
                break;
            };
            let name = entry.file_name();
            if matches!(name.to_bytes(), b"." | b"..") {
                continue;
            }
            let Ok(stat) = statat(&fd, name, AtFlags::SYMLINK_NOFOLLOW) else {
                node.access = Access::Partial;
                continue;
            };
            if stat.st_dev != self.device {
                continue;
            }
            if FileType::from_raw_mode(stat.st_mode) != FileType::Directory {
                if stat.st_nlink <= 1 || self.links.insert(stat.st_ino) {
                    node.size_bytes = node.size_bytes.saturating_add(allocated(&stat));
                    node.files += 1;
                }
                if self.links.len() > HARD_LINK_LIMIT {
                    return Err(io::Error::other("hard link budget exhausted"));
                }
                continue;
            }

            let child_fd = match open_child(&fd, name) {
                Err(Errno::XDEV) => continue,
                other => other,
            };
            let label = name.to_str().ok();
            let keep = retain
                && depth < STORED_DEPTH
                && self.slots[depth] > 0
                && node.children.len() < STORED_PER_DIR
                && label.is_some();
            if keep {
                self.slots[depth] -= 1;
            }
            let mut child = Node::new(label.unwrap_or_default(), &stat);
            match child_fd {
                Ok(child_fd) => {
                    let actual = fstat(&child_fd)?;
                    if actual.st_dev != self.device || actual.st_ino != stat.st_ino {
                        child.access = Access::Partial;
                    } else {
                        child = self.directory(child_fd, child, depth + 1, keep)?;
                    }
                }
                Err(error) => child.inaccessible(error),
            }
            node.add(&child);
            if keep {
                node.children.push(child);
            }
        }
        node.children.sort_unstable_by(|a, b| {
            b.size_bytes
                .cmp(&a.size_bytes)
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(node)
    }
}

/// Collects disk capacity and a tree from a caller-selected fixture or production root.
fn scan(root: &Path) -> io::Result<Snapshot> {
    let fd = open(root, DIR_FLAGS, Mode::empty())?;
    let stat = fstat(&fd)?;
    let capacity = fstatvfs(&fd)?;
    let root = Walk {
        device: stat.st_dev,
        deadline: Instant::now() + Duration::from_secs(119),
        entries: 0,
        slots: STORED_PER_DEPTH,
        links: HashSet::new(),
    }
    .directory(fd, Node::new("", &stat), 0, true)?;
    Ok(Snapshot {
        schema_version: 1,
        total_bytes: capacity.f_blocks.saturating_mul(capacity.f_frsize),
        used_bytes: capacity
            .f_blocks
            .saturating_sub(capacity.f_bfree)
            .saturating_mul(capacity.f_frsize),
        scanned_at_ms: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
        root,
    })
}

/// Emits one snapshot to the Hub parent. Failure leaves the previous snapshot intact.
pub(crate) fn run() -> Result<(), Box<dyn std::error::Error>> {
    serde_json::to_writer(io::stdout().lock(), &scan(Path::new("/"))?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    /// Removes only the fixture directory created by this test.
    struct Fixture(std::path::PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// Counts allocated blocks once across links and aggregates files below retained depth.
    #[test]
    fn disk_tree_aggregates_allocated_blocks_without_following_symlinks() {
        let path = std::env::temp_dir().join(format!(
            "hub-disk-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&path).unwrap();
        let fixture = Fixture(path);
        let mut deep = fixture.0.clone();
        let mut expected = allocated(&rustix::fs::stat(&deep).unwrap());
        for _ in 0..STORED_DEPTH + 2 {
            deep.push("child");
            fs::create_dir(&deep).unwrap();
            expected += allocated(&rustix::fs::stat(&deep).unwrap());
        }
        let file = deep.join("file");
        fs::write(&file, [1; 8192]).unwrap();
        expected += allocated(&rustix::fs::stat(&file).unwrap());
        fs::hard_link(&file, fixture.0.join("alias")).unwrap();
        let link = fixture.0.join("symlink");
        symlink(&deep, &link).unwrap();
        expected += allocated(&rustix::fs::lstat(&link).unwrap());
        let root = scan(&fixture.0).unwrap().root;
        assert_eq!(root.access, Access::Ok);
        assert_eq!(root.size_bytes, expected);
        assert_eq!(root.files, 2);
        let mut node = &root;
        for _ in 0..STORED_DEPTH {
            assert_eq!(node.children.len(), 1);
            node = &node.children[0];
        }
        assert!(node.children.is_empty());
        assert!(node.size_bytes > 0);
    }

    /// A denied child contributes its inode blocks and marks ancestors partial.
    #[test]
    fn disk_tree_reports_denied_directory_without_dropping_its_known_bytes() {
        let stat = rustix::fs::stat(std::env::temp_dir()).unwrap();
        let mut child = Node::new("denied", &stat);
        child.inaccessible(Errno::ACCESS);
        let mut parent = Node::new("", &stat);
        parent.add(&child);
        assert_eq!(child.access, Access::Denied);
        assert_eq!(child.unreadable_bytes, allocated(&stat));
        assert_eq!(parent.access, Access::Partial);
        assert_eq!(parent.size_bytes, 2 * allocated(&stat));
        assert_eq!(parent.unreadable_bytes, allocated(&stat));
    }
}
