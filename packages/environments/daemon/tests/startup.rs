#![cfg(target_os = "linux")]

use std::{
    fs,
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

#[test]
fn thread_creation_failure_stops_startup_before_accepting_commands() {
    let path = std::env::temp_dir().join(format!(
        "ark-env-startup-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&path).unwrap();
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = Cleanup(path.clone());
    let source = path.join("thread-failure.c");
    let library = path.join("thread-failure.so");
    fs::write(
        &source,
        "#include <pthread.h>\n#include <errno.h>\n\
         int pthread_create(pthread_t *thread, const pthread_attr_t *attributes,\n\
         void *(*start)(void *), void *argument) {\n\
         (void)thread; (void)attributes; (void)start; (void)argument; return EAGAIN; }\n",
    )
    .unwrap();
    let compiled = Command::new("cc")
        .args(["-shared", "-fPIC"])
        .arg(&source)
        .arg("-o")
        .arg(&library)
        .output()
        .unwrap();
    assert!(compiled.status.success(), "{compiled:?}");
    // Limit the fault to this daemon. Do not exhaust threads in the test runner or its host.
    let output = Command::new(env!("CARGO_BIN_EXE_ark-env"))
        .args(["serve", "--token", "startup-failure"])
        .env("LD_PRELOAD", library)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(101));
    assert!(output.stdout.is_empty(), "startup must not emit a greeting");
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("failed to spawn thread"),
        "{output:?}"
    );
}
