using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.VisualBasic.FileIO;

namespace MapBench
{
    public static class PresentMonTrace
    {
        private const uint Query = 0;
        private const uint Stop = 1;
        private const int StringBufferBytes = 2048;
        private const long MaxCsvBytes = 256L * 1024 * 1024;

        [StructLayout(LayoutKind.Sequential)]
        private struct TraceProperties
        {
            // WNODE_HEADER
            public uint BufferSize;
            public uint ProviderId;
            public ulong HistoricalContext;
            public long TimeStamp;
            public Guid Guid;
            public uint ClientContext;
            public uint Flags;
            // EVENT_TRACE_PROPERTIES after WNODE_HEADER
            public uint TraceBufferSize;
            public uint MinimumBuffers;
            public uint MaximumBuffers;
            public uint MaximumFileSize;
            public uint LogFileMode;
            public uint FlushTimer;
            public uint EnableFlags;
            public int AgeLimit;
            public uint NumberOfBuffers;
            public uint FreeBuffers;
            public uint EventsLost;
            public uint BuffersWritten;
            public uint LogBuffersLost;
            public uint RealTimeBuffersLost;
            public IntPtr LoggerThreadId;
            public uint LogFileNameOffset;
            public uint LoggerNameOffset;
        }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern uint ControlTraceW(ulong session, string name, IntPtr properties, uint code);

        private static uint Control(string name, uint code, out TraceProperties properties)
        {
            var size = Marshal.SizeOf(typeof(TraceProperties));
            var total = size + 2 * StringBufferBytes;
            properties = new TraceProperties
            {
                BufferSize = (uint)total,
                LogFileNameOffset = (uint)size,
                LoggerNameOffset = (uint)(size + StringBufferBytes)
            };
            var buffer = Marshal.AllocHGlobal(total);
            try
            {
                Marshal.Copy(new byte[total], 0, buffer, total);
                Marshal.StructureToPtr(properties, buffer, false);
                var status = ControlTraceW(0, name, buffer, code);
                if (status == 0)
                    properties = (TraceProperties)Marshal.PtrToStructure(buffer, typeof(TraceProperties));
                return status;
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }

        public static int SessionState(string name)
        {
            TraceProperties properties;
            if (Control(name, Query, out properties) != 0) return 0;
            return properties.EventsLost != 0 || properties.RealTimeBuffersLost != 0 || properties.LogBuffersLost != 0
                ? -1 : 1;
        }

        public static void StopSession(string name)
        {
            TraceProperties properties;
            Control(name, Stop, out properties);
        }

        public sealed class Summary
        {
            public string Reason { get; internal set; }
            public string SwapChain { get; internal set; }
            public long Count { get; internal set; }
            public double Fps { get; internal set; }
            public int FrameTimeSampleCount { get; internal set; }
            public double? P50Ms { get; internal set; }
            public double? P95Ms { get; internal set; }
            public double? P99Ms { get; internal set; }
            public int[] FrameMs { get; internal set; }
        }

        private static Summary Unavailable(string reason)
        {
            return new Summary { Reason = reason };
        }

        private static bool Number(string text, out decimal value)
        {
            return decimal.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out value) && value >= 0;
        }

        public static Summary Read(string path, uint pid, long startQpc, long endQpc, long frequency)
        {
            return ReadWindow(path, pid, startQpc, endQpc, frequency, false);
        }

        public static Summary ReadWindow(string path, uint pid, long startQpc, long endQpc, long frequency,
                                         bool verifiedJava2DWindow)
        {
            if (pid == 0 || startQpc < 0 || endQpc <= startQpc || frequency <= 0)
                throw new ArgumentOutOfRangeException("measurement window");
            try
            {
                var file = new FileInfo(path);
                if (!file.Exists) return Unavailable("presentmon_no_frame_data");
                if (file.Length > MaxCsvBytes) return Unavailable("presentmon_csv_too_large");
                return ReadCsv(path, pid, startQpc, endQpc, frequency, verifiedJava2DWindow);
            }
            catch (IOException) { return Unavailable("presentmon_csv_invalid"); }
            catch (MalformedLineException) { return Unavailable("presentmon_csv_invalid"); }
        }

        private static Summary ReadCsv(string path, uint pid, long startQpc, long endQpc, long frequency,
                                       bool verifiedJava2DWindow)
        {
            var times = new List<Tuple<decimal, long>>();
            var absoluteTimes = new Dictionary<decimal, long>();
            var timedDisplays = new HashSet<Tuple<string, decimal>>();
            var untimedDisplays = new HashSet<Tuple<string, decimal>>();
            var displayedChains = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var droppedChains = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var prerollChains = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var millisecondsPerTick = 1000.0 / frequency;
            var ticksPerMillisecond = frequency / 1000m;
            var latencyQuantumTicks = 0.0001m * ticksPerMillisecond;
            var windowTicks = endQpc - startQpc;
            bool sawWindowCopy = false, sawNamedChain = false;

            using (var csv = new TextFieldParser(path))
            {
                csv.SetDelimiters(",");
                var header = csv.ReadFields();
                if (header == null) return Unavailable("presentmon_no_frame_data");
                var pidColumn = Array.IndexOf(header, "ProcessID");
                var swapColumn = Array.IndexOf(header, "SwapChainAddress");
                var runtimeColumn = Array.IndexOf(header, "PresentRuntime");
                var modeColumn = Array.IndexOf(header, "PresentMode");
                var startColumn = Array.IndexOf(header, "CPUStartQPC");
                var latencyColumn = Array.IndexOf(header, "DisplayLatency");
                var durationColumn = Array.IndexOf(header, "DisplayedTime");
                var absoluteColumn = Array.IndexOf(header, "DisplayTimeAbs");
                if (Math.Min(Math.Min(pidColumn, swapColumn), Math.Min(startColumn, Math.Min(latencyColumn, durationColumn))) < 0)
                    return Unavailable("presentmon_csv_invalid");

                while (!csv.EndOfData)
                {
                    var row = csv.ReadFields();
                    uint eventPid;
                    if (row == null || row.Length != header.Length ||
                        !uint.TryParse(row[pidColumn], NumberStyles.None, CultureInfo.InvariantCulture, out eventPid))
                        return Unavailable("presentmon_csv_invalid");
                    if (eventPid != pid) continue;

                    long cpuQpc;
                    if (!long.TryParse(row[startColumn], NumberStyles.None, CultureInfo.InvariantCulture, out cpuQpc))
                        return Unavailable("presentmon_csv_invalid");
                    var cpuTicks = cpuQpc - startQpc;
                    if (cpuTicks >= windowTicks) continue;
                    var chain = row[swapColumn];
                    ulong address;
                    if (!chain.StartsWith("0x", StringComparison.OrdinalIgnoreCase) ||
                        !ulong.TryParse(chain.Substring(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out address))
                        return Unavailable("presentmon_swap_chain_unavailable");
                    // Some WGL drivers report display transitions for a composed copy without a DXGI address.
                    if (address == 0)
                    {
                        if (!verifiedJava2DWindow || absoluteColumn < 0 || runtimeColumn < 0 || modeColumn < 0 ||
                            row[runtimeColumn] != "Other" || row[modeColumn] != "Composed: Copy with GPU GDI")
                            return Unavailable("presentmon_swap_chain_unavailable");
                        sawWindowCopy = true;
                    }
                    else sawNamedChain = true;
                    if (sawWindowCopy && sawNamedChain) return Unavailable("presentmon_swap_chain_ambiguous");
                    chain = "0x" + address.ToString("X", CultureInfo.InvariantCulture);

                    Tuple<string, decimal> displayIdentity = null;
                    if (absoluteColumn >= 0 && row[absoluteColumn] != "NA")
                    {
                        decimal absoluteMs;
                        if (!Number(row[absoluteColumn], out absoluteMs)) return Unavailable("presentmon_csv_invalid");
                        displayIdentity = Tuple.Create(chain, absoluteMs);
                    }
                    var latency = row[latencyColumn];
                    var duration = row[durationColumn];
                    if (latency == "NA" && duration == "NA")
                    {
                        // Version 2.6 also writes NA when the display hold time is zero.
                        if (displayIdentity != null) untimedDisplays.Add(displayIdentity);
                        else if (cpuTicks >= 0) droppedChains.Add(chain);
                        continue;
                    }

                    decimal latencyMs, displayedMs;
                    if (!Number(latency, out latencyMs) || !Number(duration, out displayedMs) ||
                        (absoluteColumn >= 0 && displayIdentity == null))
                        return Unavailable("presentmon_csv_invalid");
                    if (displayIdentity != null) timedDisplays.Add(displayIdentity);
                    // Bound the conversion before multiplying a CSV value by QPC frequency.
                    if (latencyMs > ((decimal)windowTicks - cpuTicks + 1) / ticksPerMillisecond) continue;
                    // PresentMon expresses display latency in milliseconds with four decimals.
                    var latencyTicks = latencyMs * ticksPerMillisecond;
                    var displayTicks = cpuTicks + Math.Round(latencyTicks);
                    if (displayTicks < 0)
                    {
                        prerollChains.Add(chain);
                        continue;
                    }
                    if (displayTicks >= windowTicks) continue;
                    displayedChains.Add(chain);
                    if (displayedChains.Count > 1) return Unavailable("presentmon_swap_chain_ambiguous");
                    if (displayIdentity == null) times.Add(Tuple.Create(cpuTicks + latencyTicks, (long)displayTicks));
                    else if (!absoluteTimes.ContainsKey(displayIdentity.Item2))
                        absoluteTimes.Add(displayIdentity.Item2, (long)displayTicks);
                }
            }

            // A display without latency can be counted only if another row locates the same transition in QPC.
            if (!untimedDisplays.IsSubsetOf(timedDisplays)) return Unavailable("presentmon_measurement_incomplete");
            if (displayedChains.Count == 0)
            {
                // Require a known preroll chain and in-window non-display evidence from that same chain.
                if (!sawWindowCopy && prerollChains.Count == 1 && droppedChains.Count == 1 && prerollChains.SetEquals(droppedChains))
                    return new Summary { SwapChain = Single(prerollChains), FrameMs = new int[0] };
                return Unavailable("presentmon_no_displayed_frames");
            }
            var intervals = new List<double>();
            var offsets = new List<int>();
            const int maximumFrameEvents = 65536;
            if (absoluteTimes.Count > 0)
            {
                var orderedTimes = new List<decimal>(absoluteTimes.Keys);
                orderedTimes.Sort();
                for (var i = 0; i < Math.Min(orderedTimes.Count, maximumFrameEvents); i++)
                    offsets.Add((int)(absoluteTimes[orderedTimes[i]] * 1000m / frequency));
                offsets.Sort();
                for (var i = 1; i < orderedTimes.Count; i++)
                    intervals.Add((double)(orderedTimes[i] - orderedTimes[i - 1]));
            }
            else
            {
                times.Sort((left, right) => left.Item1.CompareTo(right.Item1));
                var previous = times[0];
                offsets.Add((int)(previous.Item2 * 1000m / frequency));
                for (var i = 1; i < times.Count; i++)
                {
                    var current = times[i];
                    var interval = current.Item2 - previous.Item2;
                    if (interval <= 0 || current.Item1 - previous.Item1 <= latencyQuantumTicks) continue;
                    intervals.Add(interval * millisecondsPerTick);
                    if (offsets.Count < maximumFrameEvents)
                        offsets.Add((int)(current.Item2 * 1000m / frequency));
                    previous = current;
                }
            }
            intervals.Sort();
            // Multiple rows for the same swap-chain display timestamp describe one transition.
            var count = intervals.Count + 1;
            return new Summary
            {
                SwapChain = Single(displayedChains), Count = count, Fps = count * (double)frequency / windowTicks,
                FrameTimeSampleCount = intervals.Count,
                P50Ms = NearestRank(intervals, 50, 1),
                P95Ms = NearestRank(intervals, 95, 20),
                P99Ms = NearestRank(intervals, 99, 100),
                FrameMs = offsets.ToArray()
            };
        }

        private static double? NearestRank(List<double> ordered, int percentile, int minimumSamples)
        {
            if (ordered.Count < minimumSamples) return null;
            var rank = ((long)ordered.Count * percentile + 99) / 100;
            return ordered[(int)rank - 1];
        }

        private static string Single(HashSet<string> chains)
        {
            foreach (var chain in chains) return chain;
            return null;
        }
    }
}
