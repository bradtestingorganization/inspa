//! Windows: the launcher and everything it starts live in one Job Object.
//!
//! Windows has no process groups to signal and no SIGTERM, so the records-and-sweep proof in procs.rs does not
//! apply. The kernel offers something stronger: a job. The shell puts the launcher in a job of its own right after
//! spawning it; every process the launcher starts (sessions, dev servers, installs, clones, detached or not) is
//! born inside that job and cannot leave it. Then:
//! - `kill()` ends every process in the job at once (the quit deadline, a launcher that died, a failed start);
//! - the job is created with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` and the shell holds its only handle, so when the
//!   shell goes away for any reason (a crash, Task Manager's End task) the kernel closes the handle and ends them.
//! Nothing is found by name, pid or age, and nothing outside the job can be touched.
//! Plain kernel32 calls, no extra crate.

use std::ffi::c_void;
use std::io;

type Handle = *mut c_void;

#[repr(C)]
#[derive(Default)]
struct BasicLimitInformation {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: u32,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[repr(C)]
#[derive(Default)]
struct ExtendedLimitInformation {
    basic: BasicLimitInformation,
    io_counters: [u64; 6],
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}

const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(attributes: *mut c_void, name: *const u16) -> Handle;
    fn SetInformationJobObject(job: Handle, class: i32, info: *const c_void, len: u32) -> i32;
    fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
    fn TerminateJobObject(job: Handle, exit_code: u32) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
}

/// A job whose processes all end when it is killed or its handle closes (dropping it, or the shell dying).
pub struct Job(Handle);

// A kernel handle: usable from any thread.
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Job {
    pub fn new() -> io::Result<Job> {
        unsafe {
            // Unnamed and not inheritable: no other process can open it or keep it alive.
            let handle = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Job(handle);
            let mut info = ExtendedLimitInformation::default();
            info.basic.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let len = std::mem::size_of::<ExtendedLimitInformation>() as u32;
            if SetInformationJobObject(job.0, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, &info as *const _ as *const c_void, len) == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }
    }

    /// Put a just-spawned process in the job; what it starts from now on is in it too.
    pub fn assign(&self, process: std::os::windows::io::RawHandle) -> io::Result<()> {
        if unsafe { AssignProcessToJobObject(self.0, process as Handle) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// End every process in the job now. Safe to call again, and when the job is already empty.
    pub fn kill(&self) {
        unsafe { TerminateJobObject(self.0, 1) };
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::io::AsRawHandle;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    #[test]
    #[cfg(target_pointer_width = "64")]
    fn the_limit_struct_has_the_size_windows_expects() {
        assert_eq!(std::mem::size_of::<ExtendedLimitInformation>(), 144);
    }

    /// A node parent that starts a detached grandchild and prints its pid, as the launcher starts a session.
    const TREE: &str = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore',windowsHide:true});console.log(c.pid);setInterval(()=>{},1000)";

    fn running(pid: u32) -> bool {
        let out = Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]).output().unwrap();
        String::from_utf8_lossy(&out.stdout).contains(&format!("\"{pid}\""))
    }

    fn gone(pid: u32) -> bool {
        let end = Instant::now() + Duration::from_secs(5);
        while running(pid) {
            if Instant::now() > end {
                return false;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        true
    }

    fn tree(job: &Job) -> (std::process::Child, u32) {
        use std::io::BufRead;
        let mut child = Command::new("node").args(["-e", TREE]).stdin(Stdio::null()).stdout(Stdio::piped()).spawn().unwrap();
        job.assign(child.as_raw_handle()).unwrap();
        let mut line = String::new();
        std::io::BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let grandchild: u32 = line.trim().parse().unwrap();
        assert!(running(grandchild));
        (child, grandchild)
    }

    #[test]
    fn kill_ends_the_process_and_a_detached_grandchild() {
        let job = Job::new().unwrap();
        let (mut child, grandchild) = tree(&job);
        job.kill();
        let _ = child.wait();
        assert!(gone(grandchild), "the detached grandchild outlived the job");
    }

    #[test]
    fn closing_the_handle_ends_them_too() {
        let job = Job::new().unwrap();
        let (mut child, grandchild) = tree(&job);
        drop(job);
        let _ = child.wait();
        assert!(gone(grandchild), "the detached grandchild outlived the closed job");
    }
}
