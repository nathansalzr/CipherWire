"""A ceiling on the memory of this service and everything it starts."""

import os
import sys

MOST_BYTES = 512 * 1024 * 1024


def limit_memory(most: int = MOST_BYTES) -> bool:
    """Returns False where the system has no such limit."""
    if os.name == "nt":
        return _limit_windows(most)
    import resource

    if sys.platform != "linux":
        return False  # macOS accepts the setting and ignores it
    # Counts memory that can be written, for each process. Children inherit it.
    resource.setrlimit(resource.RLIMIT_DATA, (most, most))
    return True


def _limit_windows(most: int) -> bool:
    """A job object: the limit is for all processes in it together."""
    import ctypes
    from ctypes import wintypes

    class Basic(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class Extended(ctypes.Structure):
        _fields_ = [
            ("Basic", Basic),
            ("IoInfo", ctypes.c_uint64 * 6),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    job_memory = 0x200
    kill_on_close = 0x2000  # the course code can't outlive this service
    extended_information = 9

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.SetInformationJobObject.argtypes = [
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.DWORD,
    ]
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]

    job = kernel.CreateJobObjectW(None, None)  # stays open for as long as the service runs
    info = Extended()
    info.Basic.LimitFlags = job_memory | kill_on_close
    info.JobMemoryLimit = most
    return bool(
        job
        and kernel.SetInformationJobObject(
            job, extended_information, ctypes.byref(info), ctypes.sizeof(info)
        )
        and kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess())
    )
