using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

namespace MapBench
{
    public sealed class JavaGpuPreference : IDisposable
    {
        private const string PreferenceKey = @"Software\Microsoft\DirectX\UserGpuPreferences";
        private readonly string value;
        private bool disposed;

        public string Executable { get; private set; }

        public JavaGpuPreference(string executable, bool integrated)
        {
            // Java uses the launcher's directory to locate the JRE. An adjacent copy gives
            // this run its own Graphics Settings identity, including on simultaneous runs.
            var copy = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(executable)),
                "javaw-benchmark-" + Guid.NewGuid().ToString("N") + ".exe");
            value = integrated ? "GpuPreference=1;" : "GpuPreference=2;";
            File.Copy(executable, copy);
            Executable = copy;
            try
            {
                using (var key = Registry.CurrentUser.CreateSubKey(PreferenceKey))
                    key.SetValue(Executable, value, RegistryValueKind.String);
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(PreferenceKey, true))
                    if (key != null && String.Equals(key.GetValue(Executable) as string, value, StringComparison.Ordinal))
                        key.DeleteValue(Executable, false);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (System.Security.SecurityException) { }
            // A target can keep its launcher image mapped while the graphics driver tears down
            // the JVM after the Job Object closes. Retry only while the copy is locked.
            for (int attempt = 0; attempt <= 40; attempt++)
            {
                if (attempt > 0) Thread.Sleep(100);
                try { File.Delete(Executable); break; }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
    }

    public sealed class GpuAdapter
    {
        public string Name;
        public string HardwareId;
        public string Luid;
        public bool? Integrated;

        [StructLayout(LayoutKind.Sequential)]
        private struct AdapterLuid
        {
            internal uint Low, High;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct AdapterDescription
        {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] internal string Name;
            internal uint Vendor, Device, Subsystem, Revision;
            internal UIntPtr DedicatedVideo, DedicatedSystem, SharedSystem;
            internal AdapterLuid Luid;
            internal uint Flags;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct OpenAdapter
        {
            internal AdapterLuid Luid;
            internal uint Handle;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct QueryAdapter
        {
            internal uint Handle, Type;
            internal IntPtr Data;
            internal uint Size;
        }

        [Flags]
        private enum AdapterType : uint
        {
            RenderSupported = 1 << 0,
            SoftwareDevice = 1 << 2,
            IndirectDisplayDevice = 1 << 6,
            Paravirtualized = 1 << 7,
            ComputeOnly = 1 << 11,
            TestOnly = 1 << 14
        }

        [DllImport("dxgi.dll")] private static extern int CreateDXGIFactory1(ref Guid id, out IntPtr factory);
        [DllImport("dxcore.dll")] private static extern int DXCoreCreateAdapterFactory(ref Guid id, out IntPtr factory);
        [DllImport("gdi32.dll")] private static extern int D3DKMTOpenAdapterFromLuid(ref OpenAdapter adapter);
        [DllImport("gdi32.dll")] private static extern int D3DKMTQueryAdapterInfo(ref QueryAdapter query);
        [DllImport("gdi32.dll")] private static extern int D3DKMTCloseAdapter(ref uint handle);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int EnumAdapters1(IntPtr factory, uint index, out IntPtr adapter);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int GetDesc1(IntPtr adapter, out AdapterDescription description);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int GetAdapterByLuid(IntPtr factory, ref AdapterLuid luid, ref Guid id, out IntPtr adapter);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int GetProperty(IntPtr adapter, uint property, UIntPtr length, out byte value);

        private static T Method<T>(IntPtr instance, int index) where T : class
        {
            IntPtr table = Marshal.ReadIntPtr(instance);
            return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(table, index * IntPtr.Size), typeof(T)) as T;
        }

        private static IntPtr OpenDxCore()
        {
            try
            {
                var id = new Guid("78ee5945-c36e-4b13-a669-005dd11c0f06");
                IntPtr core;
                return DXCoreCreateAdapterFactory(ref id, out core) >= 0 ? core : IntPtr.Zero;
            }
            catch (DllNotFoundException) { return IntPtr.Zero; }
            catch (EntryPointNotFoundException) { return IntPtr.Zero; }
        }

        private static bool? ReadBooleanProperty(IntPtr adapter, uint property)
        {
            byte value;
            return Method<GetProperty>(adapter, 6)(adapter, property, new UIntPtr(1), out value) < 0
                ? (bool?)null : value != 0;
        }

        private static bool IsHardware(IntPtr core, AdapterLuid luid, out bool? integrated)
        {
            integrated = null;
            if (core == IntPtr.Zero)
                return true; // DXGI flags are still checked when DXCore is unavailable.
            var id = new Guid("f0db4c7f-fe5a-42a2-bd62-f2a6cf6fc83e");
            IntPtr adapter;
            // IDXCoreAdapterFactory::GetAdapterByLuid.
            if (Method<GetAdapterByLuid>(core, 4)(core, ref luid, ref id, out adapter) < 0)
                return true;
            try
            {
                if (ReadBooleanProperty(adapter, 11) == false) // DXCoreAdapterProperty::IsHardware
                    return false;
                integrated = ReadBooleanProperty(adapter, 12); // DXCoreAdapterProperty::IsIntegrated
                return true;
            }
            finally { Marshal.Release(adapter); }
        }

        private static bool IsPhysicalRenderer(AdapterLuid luid)
        {
            var opened = new OpenAdapter { Luid = luid };
            if (D3DKMTOpenAdapterFromLuid(ref opened) < 0)
                return false;
            IntPtr data = IntPtr.Zero;
            try
            {
                // DXGI can expose a display-only adapter under the hardware's name and PCI IDs.
                // Query WDDM for the exact LUID's render and device type flags.
                const uint AdapterTypeQuery = 15; // KMTQAITYPE_ADAPTERTYPE
                data = Marshal.AllocHGlobal(sizeof(uint));
                var query = new QueryAdapter { Handle = opened.Handle, Type = AdapterTypeQuery, Data = data, Size = sizeof(uint) };
                if (D3DKMTQueryAdapterInfo(ref query) < 0)
                    return false;
                var flags = (AdapterType)Marshal.ReadInt32(data);
                const AdapterType excluded = AdapterType.SoftwareDevice | AdapterType.IndirectDisplayDevice |
                    AdapterType.Paravirtualized | AdapterType.ComputeOnly | AdapterType.TestOnly;
                return (flags & AdapterType.RenderSupported) != 0 && (flags & excluded) == 0;
            }
            finally
            {
                Marshal.FreeHGlobal(data);
                D3DKMTCloseAdapter(ref opened.Handle);
            }
        }

        public static GpuAdapter[] List()
        {
            var result = new List<GpuAdapter>();
            var id = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
            IntPtr factory;
            int status = CreateDXGIFactory1(ref id, out factory);
            if (status < 0)
                Marshal.ThrowExceptionForHR(status);
            IntPtr core = IntPtr.Zero;
            try
            {
                core = OpenDxCore();
                // IDXGIFactory1::EnumAdapters1.
                var enumerate = Method<EnumAdapters1>(factory, 12);
                for (uint index = 0; ; index++)
                {
                    IntPtr adapter;
                    status = enumerate(factory, index, out adapter);
                    if (status == unchecked((int)0x887A0002)) // DXGI_ERROR_NOT_FOUND
                        break;
                    if (status < 0)
                        Marshal.ThrowExceptionForHR(status);
                    try
                    {
                        AdapterDescription d;
                        // IDXGIAdapter1::GetDesc1.
                        if (Method<GetDesc1>(adapter, 10)(adapter, out d) < 0 || (d.Flags & 3) != 0 ||
                            (d.Vendor == 0x1414 && d.Device == 0x008c) || String.IsNullOrWhiteSpace(d.Name))
                            continue;
                        bool? integrated;
                        if (!IsPhysicalRenderer(d.Luid) || !IsHardware(core, d.Luid, out integrated))
                            continue;
                        result.Add(new GpuAdapter
                        {
                            Name = d.Name.Trim(),
                            HardwareId = String.Format(CultureInfo.InvariantCulture,
                                "PCI\\VEN_{0:X4}&DEV_{1:X4}&SUBSYS_{2:X8}&REV_{3:X2}", d.Vendor, d.Device, d.Subsystem, d.Revision),
                            Luid = String.Format(CultureInfo.InvariantCulture, "0x{0:x8}_0x{1:x8}", d.Luid.High, d.Luid.Low),
                            Integrated = integrated
                        });
                    }
                    finally { Marshal.Release(adapter); }
                }
                return result.ToArray();
            }
            finally
            {
                if (core != IntPtr.Zero)
                    Marshal.Release(core);
                Marshal.Release(factory);
            }
        }
    }

    internal sealed class PdhCounterArray : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct FormattedItem
        {
            internal IntPtr Name;
            internal uint Status;
            internal double Value;
        }

        internal sealed class Reading
        {
            internal string Name;
            internal double? Percent;
        }

        [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
        private static extern uint PdhOpenQuery(string source, IntPtr userData, out IntPtr query);
        [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
        private static extern uint PdhAddEnglishCounter(IntPtr query, string path, IntPtr userData, out IntPtr counter);
        [DllImport("pdh.dll")] private static extern uint PdhCollectQueryData(IntPtr query);
        [DllImport("pdh.dll")] private static extern uint PdhCloseQuery(IntPtr query);
        [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
        private static extern uint PdhGetFormattedCounterArray(IntPtr counter, uint format, ref int bytes, out int count, IntPtr items);

        private IntPtr query, counter;
        private readonly string source;

        internal PdhCounterArray(string path, string source)
        {
            this.source = source;
            uint status = PdhOpenQuery(null, IntPtr.Zero, out query);
            if (status == 0)
                status = PdhAddEnglishCounter(query, path, IntPtr.Zero, out counter);
            if (status != 0)
            {
                Dispose();
                throw Error(status);
            }
        }

        private Exception Error(uint status)
        {
            return new InvalidOperationException(source + "_pdh_0x" + status.ToString("x8", CultureInfo.InvariantCulture));
        }

        internal void Collect()
        {
            uint status = PdhCollectQueryData(query);
            if (status != 0)
                throw Error(status);
        }

        internal List<Reading> Read()
        {
            var result = new List<Reading>();
            const uint MoreData = 0x800007d2;
            const uint NoInstance = 0x800007d1;
            const uint FormatDouble = 0x00000200;
            int bytes = 0, count;
            uint status = PdhGetFormattedCounterArray(counter, FormatDouble, ref bytes, out count, IntPtr.Zero);
            if (status == NoInstance || (status == 0 && bytes == 0))
                return result;
            if (status != MoreData)
                throw Error(status);
            const int MaximumCounterBytes = 16 * 1024 * 1024;
            if (bytes <= 0 || bytes > MaximumCounterBytes)
                throw new InvalidOperationException(source + "_pdh_counter_buffer_invalid");
            IntPtr items = Marshal.AllocHGlobal(bytes);
            try
            {
                status = PdhGetFormattedCounterArray(counter, FormatDouble, ref bytes, out count, items);
                // The list can grow between the sizing and data calls.
                if (status == NoInstance || status == MoreData)
                    return result;
                if (status != 0)
                    throw Error(status);
                int size = Marshal.SizeOf(typeof(FormattedItem));
                if (count < 0 || count > bytes / size)
                    throw new InvalidOperationException(source + "_pdh_counter_buffer_invalid");
                for (int index = 0; index < count; index++)
                {
                    var item = (FormattedItem)Marshal.PtrToStructure(IntPtr.Add(items, index * size), typeof(FormattedItem));
                    result.Add(new Reading
                    {
                        Name = Marshal.PtrToStringUni(item.Name),
                        Percent = item.Status <= 1 && !(item.Value < 0 || Double.IsNaN(item.Value) || Double.IsInfinity(item.Value))
                            ? (double?)item.Value : null
                    });
                }
                return result;
            }
            finally { Marshal.FreeHGlobal(items); }
        }

        public void Dispose()
        {
            if (query != IntPtr.Zero)
            {
                PdhCloseQuery(query);
                query = IntPtr.Zero;
            }
        }
    }

    public sealed class LogicalCpuLoad : IDisposable
    {
        private const int MaximumLogicalProcessors = 256;
        private readonly PdhCounterArray counters;
        private readonly Dictionary<string, int> indices = new Dictionary<string, int>(StringComparer.Ordinal);

        [DllImport("kernel32.dll")] private static extern ushort GetActiveProcessorGroupCount();
        [DllImport("kernel32.dll")] private static extern uint GetActiveProcessorCount(ushort group);

        public string[] LogicalProcessors { get; private set; }

        public LogicalCpuLoad()
        {
            var groups = GetActiveProcessorGroupCount();
            var total = GetActiveProcessorCount(0xffff);
            var identifiers = new List<string>();
            if (total > 0 && total <= MaximumLogicalProcessors)
            {
                for (ushort group = 0; group < groups; group++)
                {
                    var active = GetActiveProcessorCount(group);
                    for (uint number = 0; number < active; number++)
                    {
                        var prefix = group.ToString(CultureInfo.InvariantCulture);
                        var suffix = number.ToString(CultureInfo.InvariantCulture);
                        indices.Add(prefix + "," + suffix, identifiers.Count);
                        identifiers.Add(prefix + ":" + suffix);
                    }
                }
                if (identifiers.Count == total)
                {
                    try { counters = new PdhCounterArray(@"\Processor Information(*)\% Processor Time", "logical_cpu_counter"); }
                    catch (InvalidOperationException) { }
                }
                else { identifiers.Clear(); indices.Clear(); }
            }
            LogicalProcessors = identifiers.ToArray();
        }

        public void Prime() { if (counters != null) counters.Collect(); }

        public double?[] Sample()
        {
            var result = new double?[LogicalProcessors.Length];
            if (counters == null) return result;
            counters.Collect();
            var seen = new HashSet<int>();
            foreach (var reading in counters.Read())
            {
                int index;
                if (reading.Name == null || !indices.TryGetValue(reading.Name, out index)) continue;
                result[index] = seen.Add(index) && reading.Percent.HasValue
                    ? (double?)Math.Round(Math.Min(100, reading.Percent.Value), 2) : null;
            }
            return result;
        }

        public void Dispose() { if (counters != null) counters.Dispose(); }
    }

    public sealed class GpuEngines : IDisposable
    {
        public sealed class Observation
        {
            public uint Pid;
            public string Luid;
            public uint PhysicalAdapter, Engine;
            public double? UtilizationPercent;
        }

        private static readonly Regex Instance = new Regex(
            @"^pid_(\d+)_luid_(0x[0-9a-f]{1,8})_(0x[0-9a-f]{1,8})_phys_(\d+)_eng_(\d+)_engtype_3D(?:#\d+)?$",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private readonly PdhCounterArray counters = new PdhCounterArray(@"\GPU Engine(*)\Utilization Percentage", "gpu_engine_counter");

        public void Prime() { counters.Collect(); }

        public Observation[] Sample(uint[] pids)
        {
            counters.Collect();
            var jobPids = new HashSet<uint>(pids);
            var result = new List<Observation>();
            foreach (var reading in counters.Read())
            {
                if (String.IsNullOrEmpty(reading.Name)) continue;
                var match = Instance.Match(reading.Name);
                uint pid, physical, engine;
                if (!match.Success || !UInt32.TryParse(match.Groups[1].Value, out pid) || !jobPids.Contains(pid) ||
                    !UInt32.TryParse(match.Groups[4].Value, out physical) || !UInt32.TryParse(match.Groups[5].Value, out engine)) continue;
                var id = String.Format(CultureInfo.InvariantCulture, "0x{0:x8}_0x{1:x8}",
                    UInt32.Parse(match.Groups[2].Value.Substring(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture),
                    UInt32.Parse(match.Groups[3].Value.Substring(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                result.Add(new Observation
                {
                    Pid = pid, Luid = id, PhysicalAdapter = physical, Engine = engine, UtilizationPercent = reading.Percent
                });
            }
            return result.ToArray();
        }

        public static Dictionary<string, double> BusiestByAdapter(Observation[] observations)
        {
            var engineTotals = new Dictionary<Tuple<string, uint, uint>, double>();
            var contexts = new HashSet<Tuple<string, uint, uint, uint>>();
            var invalid = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var row in observations)
            {
                var context = Tuple.Create(row.Luid, row.PhysicalAdapter, row.Engine, row.Pid);
                if (!row.UtilizationPercent.HasValue || !contexts.Add(context))
                {
                    invalid.Add(row.Luid);
                    continue;
                }
                var engine = Tuple.Create(row.Luid, row.PhysicalAdapter, row.Engine);
                double accumulated;
                engineTotals.TryGetValue(engine, out accumulated);
                engineTotals[engine] = accumulated + row.UtilizationPercent.Value;
            }
            var result = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
            foreach (var engine in engineTotals)
            {
                string luid = engine.Key.Item1;
                if (invalid.Contains(luid)) continue;
                double peak;
                result.TryGetValue(luid, out peak);
                result[luid] = Math.Round(Math.Min(100, Math.Max(peak, engine.Value)), 2);
            }
            return result;
        }

        public void Dispose() { counters.Dispose(); }
    }
}
