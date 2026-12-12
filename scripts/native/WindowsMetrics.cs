using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using Raster = System.Drawing.Bit\u006dap;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace MapBench
{
    public sealed class TargetJob : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct StartupInfo
        {
            internal int Size;
            internal IntPtr Reserved, Desktop, Title;
            internal int X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
            internal short Show, ReservedSize;
            internal IntPtr ReservedBytes, Stdin, Stdout, Stderr;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct StartupInfoEx
        {
            internal StartupInfo Basic;
            internal IntPtr Attributes;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInformation
        {
            internal IntPtr Process, Thread;
            internal uint Pid, ThreadId;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JobBasicLimit
        {
            internal long ProcessTime, JobTime;
            internal uint Flags;
            internal UIntPtr MinWorkingSet, MaxWorkingSet;
            internal uint ActiveProcessLimit;
            internal UIntPtr Affinity;
            internal uint PriorityClass, SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JobExtendedLimit
        {
            internal JobBasicLimit Basic;
            internal ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
            internal UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JobAccounting
        {
            internal long User, Kernel, PeriodUser, PeriodKernel;
            internal uint Faults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MemoryCounters
        {
            internal uint Size, Faults;
            internal UIntPtr PeakWorkingSet, WorkingSet, PeakPagedPool, PagedPool;
            internal UIntPtr PeakNonPagedPool, NonPagedPool, PageFile, PeakPageFile;
            internal UIntPtr PrivateUsage, PrivateWorkingSet;
            internal ulong SharedCommit;
        }

        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr CreateJobObject(IntPtr security, IntPtr name);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool SetInformationJobObject(IntPtr job, int type, ref JobExtendedLimit info, int size);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool QueryInformationJobObject(IntPtr job, int type, out JobAccounting info, int size, IntPtr sizeOut);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool QueryInformationJobObject(IntPtr job, int type, IntPtr info, int size, IntPtr sizeOut);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcess(string executable, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInformation process);
        [DllImport("kernel32.dll", EntryPoint = "CreateProcessW", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcessWithHandleList(string executable, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfoEx startup, out ProcessInformation process);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref UIntPtr size);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, UIntPtr attribute, IntPtr value, UIntPtr size, IntPtr previous, IntPtr returnedSize);
        [DllImport("kernel32.dll")] private static extern void DeleteProcThreadAttributeList(IntPtr list);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool TerminateProcess(IntPtr process, uint exitCode);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll")] private static extern uint GetActiveProcessorCount(ushort group);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool K32GetProcessMemoryInfo(IntPtr process, ref MemoryCounters memory, uint size);

        private IntPtr handle;
        public uint RootProcessId { get; private set; }

        public static string Quote(string value)
        {
            var result = new StringBuilder();
            result.Append('"');
            int slashes = 0;
            foreach (char character in value)
            {
                if (character == '\\')
                {
                    slashes++;
                    continue;
                }
                result.Append('\\', character == '"' ? slashes * 2 + 1 : slashes);
                result.Append(character);
                slashes = 0;
            }
            result.Append('\\', slashes * 2);
            return result.Append('"').ToString();
        }

        public static TargetJob Launch(string executable, string[] arguments, string directory)
        {
            return LaunchWithHandles(executable, arguments, directory, null);
        }

        private static ProcessInformation CreateSuspended(string executable, StringBuilder command, string directory, IntPtr[] inheritedHandles)
        {
            const uint createNoWindowAndSuspended = 0x08000004;
            ProcessInformation process;
            if (inheritedHandles == null)
            {
                var startup = new StartupInfo();
                startup.Size = Marshal.SizeOf(startup);
                if (!CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, false, createNoWindowAndSuspended,
                        IntPtr.Zero, directory, ref startup, out process))
                    throw LastError("CreateProcess");
                return process;
            }

            // Chrome's two IPC handles are the only handles the child can inherit.
            var size = UIntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            if (size == UIntPtr.Zero)
                throw LastError("InitializeProcThreadAttributeList sizing");
            var list = Marshal.AllocHGlobal(checked((int)size.ToUInt64()));
            var values = IntPtr.Zero;
            bool initialized = false;
            try
            {
                initialized = InitializeProcThreadAttributeList(list, 1, 0, ref size);
                if (!initialized)
                    throw LastError("InitializeProcThreadAttributeList");
                var bytes = checked(inheritedHandles.Length * IntPtr.Size);
                values = Marshal.AllocHGlobal(bytes);
                Marshal.Copy(inheritedHandles, 0, values, inheritedHandles.Length);
                const uint handleList = 0x00020002;
                if (!UpdateProcThreadAttribute(list, 0, new UIntPtr(handleList), values, new UIntPtr((uint)bytes),
                        IntPtr.Zero, IntPtr.Zero))
                    throw LastError("UpdateProcThreadAttribute");
                var startup = new StartupInfoEx();
                startup.Basic.Size = Marshal.SizeOf(startup);
                startup.Attributes = list;
                const uint extendedStartupInfoPresent = 0x00080000;
                if (!CreateProcessWithHandleList(executable, command, IntPtr.Zero, IntPtr.Zero, true,
                        createNoWindowAndSuspended | extendedStartupInfoPresent, IntPtr.Zero, directory, ref startup, out process))
                    throw LastError("CreateProcess with inherited handles");
                return process;
            }
            finally
            {
                if (initialized)
                    DeleteProcThreadAttributeList(list);
                Marshal.FreeHGlobal(values);
                Marshal.FreeHGlobal(list);
            }
        }

        public static TargetJob LaunchWithHandles(string executable, string[] arguments, string directory, IntPtr[] inheritedHandles)
        {
            var job = new TargetJob();
            job.handle = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
            if (job.handle == IntPtr.Zero)
                throw LastError("CreateJobObject");

            try
            {
                var limits = new JobExtendedLimit();
                limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                if (!SetInformationJobObject(job.handle, 9, ref limits, Marshal.SizeOf(limits)))
                    throw LastError("SetInformationJobObject");

                var command = new StringBuilder(Quote(executable));
                foreach (string argument in arguments)
                    command.Append(' ').Append(Quote(argument));
                var process = CreateSuspended(executable, command, directory, inheritedHandles);
                job.RootProcessId = process.Pid;
                try
                {
                    if (!AssignProcessToJobObject(job.handle, process.Process))
                    {
                        var error = LastError("AssignProcessToJobObject");
                        TerminateProcess(process.Process, 1);
                        throw error;
                    }
                    if (ResumeThread(process.Thread) == UInt32.MaxValue)
                        throw LastError("ResumeThread");
                }
                finally
                {
                    CloseHandle(process.Thread);
                    CloseHandle(process.Process);
                }
                return job;
            }
            catch
            {
                job.Dispose();
                throw;
            }
        }

        public static int LogicalProcessors { get { return (int)GetActiveProcessorCount(0xffff); } }
        public bool IsRunning { get { return Accounting().ActiveProcesses > 0; } }
        public long CpuTicks
        {
            get
            {
                var accounting = Accounting();
                return accounting.User + accounting.Kernel;
            }
        }

        private JobAccounting Accounting()
        {
            JobAccounting result;
            if (!QueryInformationJobObject(handle, 1, out result, Marshal.SizeOf(typeof(JobAccounting)), IntPtr.Zero))
                throw LastError("QueryInformationJobObject accounting");
            return result;
        }

        public uint[] ProcessIds()
        {
            int capacity = 32;
            while (capacity <= 65536)
            {
                int size = 8 + IntPtr.Size * capacity;
                IntPtr info = Marshal.AllocHGlobal(size);
                try
                {
                    if (!QueryInformationJobObject(handle, 3, info, size, IntPtr.Zero))
                    {
                        if (Marshal.GetLastWin32Error() == 234)
                            continue;
                        throw LastError("QueryInformationJobObject process IDs");
                    }
                    int count = Marshal.ReadInt32(info, 4);
                    var pids = new uint[count];
                    for (int index = 0; index < count; index++)
                        pids[index] = (uint)Marshal.ReadIntPtr(info, 8 + IntPtr.Size * index).ToInt64();
                    return pids;
                }
                finally
                {
                    Marshal.FreeHGlobal(info);
                    capacity *= 2;
                }
            }
            throw new InvalidOperationException("The target job process list exceeded the supported maximum.");
        }

        public ulong PrivateWorkingSet(uint[] pids)
        {
            if (pids.Length == 0)
                throw new InvalidOperationException("target_processes_unavailable");
            ulong total = 0;
            foreach (uint pid in pids)
            {
                IntPtr process = OpenProcess(0x0410, false, pid);
                if (process == IntPtr.Zero)
                    throw LastError("OpenProcess for private working set");
                try
                {
                    bool member;
                    if (!IsProcessInJob(process, handle, out member) || !member)
                        throw new InvalidOperationException("process_identity_changed_during_sampling");
                    var counters = new MemoryCounters();
                    counters.Size = (uint)Marshal.SizeOf(counters);
                    var unavailable = new UIntPtr(UIntPtr.Size == 8 ? UInt64.MaxValue : UInt32.MaxValue);
                    counters.PrivateWorkingSet = unavailable;
                    if (!K32GetProcessMemoryInfo(process, ref counters, counters.Size))
                        throw LastError("K32GetProcessMemoryInfo PROCESS_MEMORY_COUNTERS_EX2");
                    if (counters.PrivateWorkingSet == unavailable)
                        throw new InvalidOperationException("private_working_set_counter_not_written");
                    total += counters.PrivateWorkingSet.ToUInt64();
                }
                finally { CloseHandle(process); }
            }
            return total;
        }

        internal IntPtr OpenOwnedProcess(uint pid)
        {
            const uint ProcessQueryLimitedInformation = 0x1000;
            IntPtr process = OpenProcess(ProcessQueryLimitedInformation, false, pid);
            bool member;
            if (process == IntPtr.Zero || (IsProcessInJob(process, handle, out member) && member)) return process;
            CloseHandle(process);
            return IntPtr.Zero;
        }

        public void Dispose()
        {
            if (handle != IntPtr.Zero)
            {
                CloseHandle(handle);
                handle = IntPtr.Zero;
            }
        }

        private static Win32Exception LastError(string operation)
        {
            int code = Marshal.GetLastWin32Error();
            return new Win32Exception(code, operation + " (Win32 " + code + ")");
        }
    }

    public sealed class TargetThreadLoad
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct ThreadEntry
        {
            internal uint Size, Usage, Id, Owner;
            internal int BasePriority, DeltaPriority;
            internal uint Flags;
        }

        private struct ThreadTime
        {
            internal uint Owner;
            internal long Created100ns, Cpu100ns;
        }

        private sealed class Snapshot
        {
            internal long Boundary;
            internal bool CompleteJobs = true;
            internal Dictionary<uint, long> JobProcesses = new Dictionary<uint, long>();
            internal Dictionary<uint, ThreadTime> Threads;
        }

        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint id);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool Thread32First(IntPtr snapshot, ref ThreadEntry entry);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool Thread32Next(IntPtr snapshot, ref ThreadEntry entry);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenThread(uint access, bool inherit, uint id);
        [DllImport("kernel32.dll")] private static extern uint GetProcessIdOfThread(IntPtr thread);
        [DllImport("kernel32.dll")] private static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
        [DllImport("kernel32.dll")] private static extern bool GetThreadTimes(IntPtr thread, out long created, out long exited, out long kernel, out long user);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);

        private readonly TargetJob job;
        private Snapshot previous;
        public bool StableProcessTree { get; private set; }

        public TargetThreadLoad(TargetJob job) { this.job = job; }

        public void Prime(uint[] pids) { previous = Capture(pids); }

        public double? Sample(uint[] pids)
        {
            StableProcessTree = false;
            var before = previous;
            previous = null;
            var current = Capture(pids);
            previous = current;
            if (before == null || !before.CompleteJobs || !current.CompleteJobs || current.JobProcesses.Count == 0 ||
                before.JobProcesses.Count != current.JobProcesses.Count) return null;
            foreach (var process in current.JobProcesses)
            {
                long created;
                if (!before.JobProcesses.TryGetValue(process.Key, out created) || created != process.Value) return null;
            }
            StableProcessTree = true;
            var interval = (current.Boundary - before.Boundary) / (double)Stopwatch.Frequency;
            if (interval <= 0 || before.Threads == null || current.Threads == null) return null;
            long? busiest = null;
            foreach (var thread in current.Threads)
            {
                ThreadTime first, last = thread.Value;
                if (!before.Threads.TryGetValue(thread.Key, out first) || first.Owner != last.Owner ||
                    first.Created100ns != last.Created100ns) continue;
                long used = last.Cpu100ns - first.Cpu100ns;
                if (used < 0) return null;
                if (!busiest.HasValue || used > busiest.Value) busiest = used;
            }
            return busiest.HasValue ? (double?)Math.Round(Math.Min(100, busiest.Value / interval / 100000.0), 2) : null;
        }

        private Snapshot Capture(uint[] pids)
        {
            var beginning = Stopwatch.GetTimestamp();
            var snapshot = new Snapshot();
            var handles = new List<IntPtr>(pids.Length);
            try
            {
                foreach (uint pid in pids)
                {
                    var handle = job.OpenOwnedProcess(pid);
                    if (handle == IntPtr.Zero) { snapshot.CompleteJobs = false; continue; }
                    handles.Add(handle);
                    long created, exited, kernel, user;
                    if (GetProcessTimes(handle, out created, out exited, out kernel, out user) && created > 0)
                        snapshot.JobProcesses[pid] = created;
                    else snapshot.CompleteJobs = false;
                }
                if (snapshot.CompleteJobs && snapshot.JobProcesses.Count > 0)
                    snapshot.Threads = ThreadTimes(snapshot.JobProcesses);
                snapshot.Boundary = (beginning + Stopwatch.GetTimestamp()) / 2;
                return snapshot;
            }
            finally { foreach (var handle in handles) CloseHandle(handle); }
        }

        private static Dictionary<uint, ThreadTime> ThreadTimes(Dictionary<uint, long> owners)
        {
            const uint SnapshotThreads = 4, ThreadQueryLimitedInformation = 0x0800;
            const int NoMoreFiles = 18, InvalidParameter = 87, MaximumObservedThreads = 8192;
            IntPtr snapshot = CreateToolhelp32Snapshot(SnapshotThreads, 0);
            if (snapshot == new IntPtr(-1)) return null;
            try
            {
                var result = new Dictionary<uint, ThreadTime>();
                var entrySize = (uint)Marshal.SizeOf(typeof(ThreadEntry));
                var entry = new ThreadEntry { Size = entrySize };
                if (!Thread32First(snapshot, ref entry)) return null;
                do
                {
                    if (entry.Size >= 16 && owners.ContainsKey(entry.Owner))
                    {
                        if (result.Count >= MaximumObservedThreads) return null;
                        var thread = OpenThread(ThreadQueryLimitedInformation, false, entry.Id);
                        if (thread == IntPtr.Zero)
                        {
                            // A thread can exit between the list snapshot and OpenThread.
                            if (Marshal.GetLastWin32Error() != InvalidParameter) return null;
                        }
                        else
                        {
                            try
                            {
                                if (GetProcessIdOfThread(thread) == entry.Owner)
                                {
                                    long created, exited, kernel, user;
                                    if (!GetThreadTimes(thread, out created, out exited, out kernel, out user) ||
                                        created <= 0 || kernel < 0 || user < 0) return null;
                                    result.Add(entry.Id, new ThreadTime
                                    {
                                        Owner = entry.Owner, Created100ns = created, Cpu100ns = kernel + user
                                    });
                                }
                            }
                            finally { CloseHandle(thread); }
                        }
                    }
                    entry.Size = entrySize;
                } while (Thread32Next(snapshot, ref entry));
                return Marshal.GetLastWin32Error() == NoMoreFiles ? result : null;
            }
            finally { CloseHandle(snapshot); }
        }
    }

    public sealed class TargetWindow
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct Rectangle
        {
            internal int Left, Top, Right, Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Point
        {
            internal int X, Y;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct MonitorInfo
        {
            internal uint Size;
            internal Rectangle Monitor, Work;
            internal uint Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] internal string Device;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MemoryStatus
        {
            internal uint Size, Load;
            internal ulong TotalPhysical, AvailablePhysical, TotalPage, AvailablePage;
            internal ulong TotalVirtual, AvailableVirtual, AvailableExtended;
        }

        [StructLayout(LayoutKind.Explicit, Size = 220)]
        private struct DisplayMode
        {
            // DEVMODEW size and display frequency fields.
            [FieldOffset(68)] internal ushort Size;
            [FieldOffset(184)] internal uint Frequency;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SystemPowerStatus
        {
            internal byte AcLineStatus, BatteryFlag, BatteryLifePercent, SystemStatusFlag;
            internal uint BatteryLifeTime, BatteryFullLifeTime;
        }

        private delegate bool WindowCallback(IntPtr window, IntPtr data);
        [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr data);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint relationship);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder className, int size);
        [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out Rectangle rectangle);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rectangle rectangle);
        [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window, ref Point point);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool SetWindowPos(IntPtr window, IntPtr after,
            int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
        [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
        [DllImport("user32.dll")] private static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, uint attribute, out int value, uint size);
        [DllImport("kernel32.dll")] private static extern bool GlobalMemoryStatusEx(ref MemoryStatus status);
        [DllImport("kernel32.dll")] private static extern bool GetSystemPowerStatus(out SystemPowerStatus status);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern bool EnumDisplaySettings(string device, int mode, ref DisplayMode settings);

        public IntPtr Handle;
        public uint Pid;
        public int OwnedWindowCount;
        public int ClientWidth;
        public int ClientHeight;
        public int MonitorWidth;
        public int MonitorHeight;
        private Rectangle windowBounds, monitorBounds;
        private Point clientOrigin;
        private bool hasPosition;
        public string Device;
        public string Reason;

        public bool MatchesBrowserViewport(int width, int height)
        {
            return Reason == null && hasPosition && ClientWidth == width && ClientHeight == height &&
                clientOrigin.X == monitorBounds.Left && clientOrigin.Y == monitorBounds.Top &&
                windowBounds.Left == clientOrigin.X && windowBounds.Top == clientOrigin.Y &&
                windowBounds.Right == clientOrigin.X + width && windowBounds.Bottom == clientOrigin.Y + height &&
                width <= MonitorWidth && height <= MonitorHeight;
        }

        public string PlaceBrowserViewport(int width, int height)
        {
            if (Reason != null || !hasPosition || width <= 0 || height <= 0)
                return "target_viewport_placement_failed";
            if (width > MonitorWidth || height > MonitorHeight)
                return "target_viewport_exceeds_monitor";
            if (MatchesBrowserViewport(width, height)) return null;

            IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (previous == IntPtr.Zero) return "target_viewport_placement_failed";
            try
            {
                // Chrome has entered fullscreen to remove its chrome. Skip its pre-resize callback,
                // which otherwise replaces bounded fullscreen dimensions with the whole monitor.
                const uint NoZOrder = 0x0004, NoActivate = 0x0010, NoSendChanging = 0x0400, AsyncWindowPos = 0x4000;
                return SetWindowPos(Handle, IntPtr.Zero, monitorBounds.Left, monitorBounds.Top, width, height,
                    NoZOrder | NoActivate | NoSendChanging | AsyncWindowPos) ? null : "target_viewport_placement_failed";
            }
            finally { SetThreadDpiAwarenessContext(previous); }
        }

        public bool IsForeground()
        {
            return Reason == null && Handle != IntPtr.Zero && GetForegroundWindow() == Handle;
        }

        public void RequestForeground()
        {
            if (Reason == null && Handle != IntPtr.Zero && !IsForeground()) SetForegroundWindow(Handle);
        }

        public static ulong TotalPhysicalMemory()
        {
            var status = new MemoryStatus();
            status.Size = (uint)Marshal.SizeOf(status);
            return GlobalMemoryStatusEx(ref status) ? status.TotalPhysical : 0;
        }

        public static uint? RefreshHz(string device)
        {
            if (String.IsNullOrEmpty(device)) return null;
            var mode = new DisplayMode { Size = (ushort)Marshal.SizeOf(typeof(DisplayMode)) };
            return EnumDisplaySettings(device, -1, ref mode) && mode.Frequency > 1 ? mode.Frequency : (uint?)null;
        }

        public static string PowerSource()
        {
            SystemPowerStatus status;
            if (!GetSystemPowerStatus(out status)) return "unknown";
            if (status.AcLineStatus == 1) return "ac";
            return status.AcLineStatus == 0 ? "battery" : "unknown";
        }

        public static TargetWindow Find(uint[] pids, string prefix)
        {
            return Find(pids, prefix, null, null);
        }

        public static TargetWindow Find(uint[] pids, string prefix, string alternatePrefix, string fallbackClass)
        {
            var result = new TargetWindow();
            var processIds = new HashSet<uint>(pids);
            var title = new StringBuilder(512);
            var className = new StringBuilder(256);
            IntPtr fallback = IntPtr.Zero;
            uint fallbackPid = 0;
            int matched = 0;
            EnumWindows(delegate(IntPtr window, IntPtr data)
            {
                uint pid;
                if (!IsWindowVisible(window) || GetWindow(window, 4) != IntPtr.Zero ||
                    GetWindowThreadProcessId(window, out pid) == 0 || !processIds.Contains(pid))
                    return true;
                int cloaked;
                if (DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0 && cloaked != 0)
                    return true;
                if (GetWindowText(window, title, title.Capacity) == 0)
                    return true;
                result.OwnedWindowCount++;
                string text = title.ToString();
                if (text.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) ||
                    (!String.IsNullOrEmpty(alternatePrefix) && text.StartsWith(alternatePrefix, StringComparison.OrdinalIgnoreCase)))
                {
                    matched++;
                    result.Handle = window;
                    result.Pid = pid;
                }
                else if (!String.IsNullOrEmpty(fallbackClass) &&
                    GetClassName(window, className, className.Capacity) != 0 &&
                    className.ToString().Equals(fallbackClass, StringComparison.Ordinal))
                {
                    fallback = window;
                    fallbackPid = pid;
                }
                return true;
            }, IntPtr.Zero);
            if (matched == 0 && result.OwnedWindowCount == 1 && fallback != IntPtr.Zero)
            {
                matched = 1;
                result.Handle = fallback;
                result.Pid = fallbackPid;
            }
            if (matched != 1)
            {
                result.Handle = IntPtr.Zero;
                result.Reason = matched == 0 ? "target_window_not_found" : "target_window_ambiguous";
                return result;
            }
            if (IsIconic(result.Handle))
            {
                result.Reason = "target_window_minimized";
                return result;
            }

            IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4)); // Per-monitor DPI awareness v2
            if (previous == IntPtr.Zero)
            {
                result.Reason = "physical_pixel_dpi_context_unavailable";
                return result;
            }
            try
            {
                Rectangle client;
                var monitor = new MonitorInfo();
                monitor.Size = (uint)Marshal.SizeOf(monitor);
                if (!GetClientRect(result.Handle, out client) ||
                    !GetMonitorInfo(MonitorFromWindow(result.Handle, 2), ref monitor))
                {
                    result.Reason = "window_dimensions_unavailable";
                    return result;
                }
                result.ClientWidth = client.Right - client.Left;
                result.ClientHeight = client.Bottom - client.Top;
                result.MonitorWidth = monitor.Monitor.Right - monitor.Monitor.Left;
                result.MonitorHeight = monitor.Monitor.Bottom - monitor.Monitor.Top;
                result.monitorBounds = monitor.Monitor;
                result.hasPosition = GetWindowRect(result.Handle, out result.windowBounds) &&
                    ClientToScreen(result.Handle, ref result.clientOrigin);
                result.Device = monitor.Device;
                if (result.ClientWidth <= 0 || result.ClientHeight <= 0)
                    result.Reason = "target_window_has_no_client_area";
                return result;
            }
            finally { SetThreadDpiAwarenessContext(previous); }
        }

        public sealed class Capture
        {
            private Thread worker;
            public long PixelsReadQpc;
            public byte[] Png;
            public int Width, Height;
            public string Reason;
            public string Source;

            public bool Wait(int milliseconds)
            {
                return worker.Join(milliseconds);
            }

            public static bool PngHasVariation(Stream stream)
            {
                using (var image = Image.FromStream(stream, false, true))
                    return HasVariation((Raster)image);
            }

            private static bool HasVariation(Raster raster)
            {
                var bounds = new System.Drawing.Rectangle(0, 0, raster.Width, raster.Height);
                var data = raster.LockBits(bounds, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                try
                {
                    var row = new byte[raster.Width * 3];
                    Marshal.Copy(data.Scan0, row, 0, row.Length);
                    byte blue = row[0], green = row[1], red = row[2];
                    for (int y = 0; y < raster.Height; y++)
                    {
                        Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
                        for (int x = 0; x < row.Length; x += 3)
                            if (row[x] != blue || row[x + 1] != green || row[x + 2] != red)
                                return true;
                    }
                    return false;
                }
                finally { raster.UnlockBits(data); }
            }

            private static bool CanReadFromScreen(IntPtr target, Point origin, int width, int height)
            {
                if (GetForegroundWindow() != target)
                    return false;
                var monitor = new MonitorInfo();
                monitor.Size = (uint)Marshal.SizeOf(monitor);
                if (!GetMonitorInfo(MonitorFromWindow(target, 2), ref monitor) ||
                    origin.X < monitor.Monitor.Left || origin.Y < monitor.Monitor.Top ||
                    origin.X + width > monitor.Monitor.Right || origin.Y + height > monitor.Monitor.Bottom)
                    return false;
                for (IntPtr above = GetWindow(target, 3); above != IntPtr.Zero; above = GetWindow(above, 3))
                {
                    Rectangle area;
                    int cloaked;
                    if (!IsWindowVisible(above) || IsIconic(above) ||
                        (DwmGetWindowAttribute(above, 14, out cloaked, 4) == 0 && cloaked != 0) ||
                        !GetWindowRect(above, out area))
                        continue;
                    if (area.Left < origin.X + width && area.Right > origin.X &&
                        area.Top < origin.Y + height && area.Bottom > origin.Y)
                        return false;
                }
                return true;
            }

            private static bool TryScreenCapture(TargetWindow window, Graphics graphics, int width, int height)
            {
                var origin = new Point();
                if (!ClientToScreen(window.Handle, ref origin) || !CanReadFromScreen(window.Handle, origin, width, height))
                    return false;
                graphics.CopyFromScreen(origin.X, origin.Y, 0, 0, new Size(width, height));
                Rectangle client;
                var after = new Point();
                uint pid;
                return ClientToScreen(window.Handle, ref after) && after.X == origin.X && after.Y == origin.Y &&
                    GetClientRect(window.Handle, out client) &&
                    client.Right - client.Left == width && client.Bottom - client.Top == height &&
                    GetWindowThreadProcessId(window.Handle, out pid) != 0 && pid == window.Pid &&
                    CanReadFromScreen(window.Handle, origin, width, height);
            }

            internal static Capture Start(TargetWindow window)
            {
                var capture = new Capture();
                capture.Source = "Win32.PrintWindow";
                capture.worker = new Thread(delegate()
                {
                    try
                    {
                        if (window.Reason != null)
                        {
                            capture.Reason = window.Reason;
                            return;
                        }
                        SetThreadDpiAwarenessContext(new IntPtr(-4));
                        uint pid, affinity;
                        if (GetWindowThreadProcessId(window.Handle, out pid) == 0 || pid != window.Pid)
                        {
                            capture.Reason = "target_window_changed_before_capture";
                            return;
                        }
                        if (IsIconic(window.Handle))
                        {
                            capture.Reason = "target_window_minimized";
                            return;
                        }
                        if (GetWindowDisplayAffinity(window.Handle, out affinity) && affinity != 0)
                        {
                            capture.Reason = "target_window_protected";
                            return;
                        }
                        Rectangle client;
                        if (!GetClientRect(window.Handle, out client))
                        {
                            capture.Reason = "window_dimensions_unavailable";
                            return;
                        }
                        capture.Width = client.Right - client.Left;
                        capture.Height = client.Bottom - client.Top;
                        using (var image = new Raster(capture.Width, capture.Height, PixelFormat.Format24bppRgb))
                        using (var graphics = Graphics.FromImage(image))
                        {
                            bool success = false;
                            foreach (uint flags in new uint[] { 3, 1 })
                            {
                                IntPtr dc = graphics.GetHdc();
                                bool printed;
                                try { printed = PrintWindow(window.Handle, dc, flags); }
                                finally { graphics.ReleaseHdc(dc); }
                                var readAt = Stopwatch.GetTimestamp();
                                if (printed && HasVariation(image))
                                {
                                    capture.PixelsReadQpc = readAt;
                                    success = true;
                                    break;
                                }
                            }
                            if (!success)
                            {
                                var copied = TryScreenCapture(window, graphics, capture.Width, capture.Height);
                                var readAt = Stopwatch.GetTimestamp();
                                success = copied && HasVariation(image);
                                if (!success)
                                {
                                    capture.Reason = "target_capture_blank_or_foreground_visibility_unconfirmed";
                                    return;
                                }
                                capture.Source = "Win32.CopyFromScreen.unoccluded_client";
                                capture.PixelsReadQpc = readAt;
                            }
                            using (var output = new MemoryStream())
                            {
                                image.Save(output, ImageFormat.Png);
                                capture.Png = output.ToArray();
                            }
                        }
                    }
                    catch (Exception error) { capture.Reason = error.Message; }
                });
                capture.worker.IsBackground = true;
                capture.worker.Start();
                return capture;
            }
        }

        public Capture BeginCapture()
        {
            return Capture.Start(this);
        }
    }

    public sealed class WindowLiveness
    {
        private const uint ProbeTimeoutMs = 2000;
        private readonly IntPtr window;
        private readonly uint pid, threadId;
        private readonly long start, end;
        private readonly List<long[]> checks = new List<long[]>();
        private volatile int responses, timeouts;
        private volatile bool sustained, interrupted, stopping;

        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
        [DllImport("kernel32.dll")] private static extern void SetLastError(uint error);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SendMessageTimeoutW(IntPtr window, uint message, IntPtr wParam,
            IntPtr lParam, uint flags, uint timeout, out UIntPtr result);

        public int LivenessResponses { get { return responses; } }
        public int LivenessTimeouts { get { return timeouts; } }
        public bool LivenessSustained { get { return sustained; } }
        public bool LivenessInterrupted { get { return interrupted; } }
        public bool LivenessAvailable { get { return threadId != 0; } }

        // Send and completion on the measurement clock, followed by 1 for a response or 0 for a timeout.
        public long[][] LivenessChecks { get { lock (checks) return checks.ToArray(); } }

        private void Record(long sent, long finished, bool replied)
        {
            lock (checks) checks.Add(new[] { (sent - start) * 1000 / Stopwatch.Frequency,
                (finished - start) * 1000 / Stopwatch.Frequency, replied ? 1L : 0L });
        }

        public WindowLiveness(TargetWindow target, long beginning, long finish)
        {
            window = target.Handle;
            pid = target.Pid;
            start = beginning;
            end = finish;
            uint observed;
            var thread = GetWindowThreadProcessId(window, out observed);
            if (window == IntPtr.Zero || observed != pid || thread == 0) return;
            threadId = thread;
            new Thread(delegate()
            {
                try { Collect(); }
                catch (Exception) { interrupted = true; }
            }) { IsBackground = true }.Start();
        }

        public void Stop() { stopping = true; }

        private bool SameWindow()
        {
            uint observed;
            return GetWindowThreadProcessId(window, out observed) == threadId && observed == pid;
        }

        private void Collect()
        {
            var frequency = Stopwatch.Frequency;
            var fullTimeout = ProbeTimeoutMs * frequency / 1000;
            var consecutive = 0;
            var began = 0L;
            while (!stopping && Stopwatch.GetTimestamp() < end)
            {
                if (!SameWindow()) { interrupted = true; return; }
                var sent = Stopwatch.GetTimestamp();
                var remainingMs = (end - sent) * 1000 / frequency;
                if (remainingMs <= 0) return;
                var timeout = (uint)Math.Min(ProbeTimeoutMs, remainingMs);
                UIntPtr ignored;
                SetLastError(0);
                // WM_NULL, SMTO_BLOCK | SMTO_ERRORONEXIT. The worker owns its waiting time.
                var success = SendMessageTimeoutW(window, 0, IntPtr.Zero, IntPtr.Zero, 0x21, timeout, out ignored) != IntPtr.Zero;
                var error = Marshal.GetLastWin32Error();
                var now = Stopwatch.GetTimestamp();
                if (stopping || now >= end) return;
                if (!SameWindow()) { interrupted = true; return; }
                if (success)
                {
                    Record(sent, now, true);
                    responses++;
                    consecutive = 0;
                }
                else if (error == 1460 && timeout == ProbeTimeoutMs)
                {
                    Record(sent, now, false);
                    timeouts++;
                    if (++consecutive == 1) began = sent;
                    if (consecutive >= 2 && now - began >= fullTimeout * 2 - frequency / 20) sustained = true;
                }
                else if (timeout == ProbeTimeoutMs)
                {
                    interrupted = true;
                    return;
                }
                var next = sent + frequency;
                while (!stopping && Stopwatch.GetTimestamp() < Math.Min(next, end)) Thread.Sleep(25);
            }
        }
    }
}
