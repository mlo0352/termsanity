use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path};

#[derive(Deserialize)]
struct Entry {
    path: String,
    length: u64,
    sha256: String,
}
/// The manifest comes from the executable, never from the writable cache.
pub fn valid(root: &Path, manifest: &str) -> bool {
    let Ok(entries) = serde_json::from_str::<Vec<Entry>>(manifest) else {
        return false;
    };
    if entries.is_empty() {
        return false;
    }
    let Ok(base) = fs::canonicalize(root) else {
        return false;
    };
    for entry in entries {
        let path = Path::new(&entry.path);
        if path.is_absolute()
            || path
                .components()
                .any(|c| !matches!(c, Component::Normal(_)))
        {
            return false;
        }
        let candidate = root.join(path);
        let Ok(actual) = fs::canonicalize(&candidate) else {
            return false;
        };
        if !actual.starts_with(&base) {
            return false;
        }
        let Ok(metadata) = fs::metadata(&candidate) else {
            return false;
        };
        if !metadata.is_file() || metadata.len() != entry.length {
            return false;
        }
        let Ok(mut file) = File::open(&candidate) else {
            return false;
        };
        let mut digest = Sha256::new();
        let mut buffer = [0u8; 65536];
        loop {
            match file.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => digest.update(&buffer[..count]),
                Err(_) => return false,
            }
        }
        if format!("{:x}", digest.finalize()) != entry.sha256 {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (std::path::PathBuf, String) {
        let root = std::env::temp_dir().join(format!(
            "termsanity-integrity-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("service.cjs"), b"verified").unwrap();
        let manifest=serde_json::json!([{"path":"service.cjs","length":8,"sha256":format!("{:x}",Sha256::digest(b"verified"))}]).to_string();
        (root, manifest)
    }
    #[test]
    fn detects_missing_and_same_size_damaged_files_despite_ready_marker() {
        let (root, manifest) = fixture();
        fs::write(root.join(".ready"), b"ok").unwrap();
        assert!(valid(&root, &manifest));
        fs::write(root.join("service.cjs"), b"modified").unwrap();
        assert!(!valid(&root, &manifest));
        fs::remove_file(root.join("service.cjs")).unwrap();
        assert!(!valid(&root, &manifest));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn rejects_empty_manifests_and_escaping_paths() {
        let (root, _) = fixture();
        assert!(!valid(&root, "[]"));
        let manifest =
            serde_json::json!([{"path":"../outside","length":0,"sha256":""}]).to_string();
        assert!(!valid(&root, &manifest));
        fs::remove_dir_all(root).unwrap();
    }
}
