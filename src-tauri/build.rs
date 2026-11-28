use sha2::{Digest, Sha256};
use std::env;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

fn collect_files(current: &Path, files: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in fs::read_dir(current)? {
        let entry = entry?;
        let path = entry.path();
        let metadata = fs::metadata(&path)?;
        if metadata.is_dir() {
            collect_files(&path, files)?;
        } else if metadata.is_file() {
            files.push(path);
        }
    }
    Ok(())
}

fn main() {
    println!("cargo:rerun-if-env-changed=TERMSANITY_UPDATE_TEST_DATA");
    tauri_build::build();

    // Debug builds run from the checked-out runtime folder. Release builds embed it.
    if env::var("PROFILE").as_deref() != Ok("release") {
        return;
    }

    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let runtime = manifest.parent().unwrap().join("runtime");
    println!("cargo:rerun-if-changed={}", runtime.display());
    assert!(
        runtime.is_dir(),
        "runtime is missing; run `npm run build` before building a release"
    );

    let mut files = Vec::new();
    collect_files(&runtime, &mut files).unwrap();
    files.sort();

    let archive_path = PathBuf::from(env::var("OUT_DIR").unwrap()).join("runtime.zip");
    let mut archive = ZipWriter::new(File::create(&archive_path).unwrap());
    let default_options =
        SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let mut manifest_entries = Vec::new();
    for path in files {
        let name = path
            .strip_prefix(&runtime)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let options = if name == "node" {
            default_options.unix_permissions(0o755)
        } else {
            default_options
        };
        archive.start_file(&name, options).unwrap();
        let mut source = File::open(&path).unwrap();
        let mut hasher = Sha256::new();
        let mut length = 0u64;
        let mut buffer = [0u8; 65536];
        loop {
            let read = source.read(&mut buffer).unwrap();
            if read == 0 {
                break;
            }
            archive.write_all(&buffer[..read]).unwrap();
            hasher.update(&buffer[..read]);
            length += read as u64;
        }
        manifest_entries.push(serde_json::json!({"path":name,"length":length,"sha256":format!("{:x}",hasher.finalize())}));
    }
    archive.finish().unwrap();
    fs::write(
        PathBuf::from(env::var("OUT_DIR").unwrap()).join("runtime-manifest.json"),
        serde_json::to_vec(&manifest_entries).unwrap(),
    )
    .unwrap();

    let mut bytes = Vec::new();
    File::open(&archive_path)
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    let mut hash = 0xcbf29ce484222325u64;
    for byte in bytes {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }

    println!(
        "cargo:rustc-env=TERMSANITY_RUNTIME_ID={}-{:016x}",
        env::var("CARGO_PKG_VERSION").unwrap(),
        hash
    );
}
