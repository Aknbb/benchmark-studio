using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

namespace MapBench
{
    public sealed class ChromeRenderer : IDisposable
    {
        public sealed class Snapshot
        {
            public string Name;
            public uint VendorId, DeviceId, SubsystemId, Revision, GpuProcessId;
            public long AtMs;
        }

        public sealed class ViewportSnapshot
        {
            public int BrowserWidth, BrowserHeight;
            public int Left, Top, Width, Height, BackingWidth, BackingHeight;
            public bool CanvasAvailable;
            public long AtQpc;

            public bool MatchesCanvas(int width, int height)
            {
                return CanvasAvailable && BrowserWidth == width && BrowserHeight == height && Left == 0 && Top == 0 &&
                    Width == width && Height == height && BackingWidth == width && BackingHeight == height;
            }
        }

        private sealed class ProbeException : Exception
        {
            public ProbeException(string reason) : base(reason) { }
        }

        private static readonly Regex D3d11Renderer = new Regex(
            @"^ANGLE \([^,]+,\s+(.+?)\s+\(0x([0-9a-f]{4,8})\)\s+Direct3D11(?:\s|,)",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private const int MaximumReplyBytes = 256 * 1024;
        private readonly AnonymousPipeServerStream requests;
        private readonly AnonymousPipeServerStream replies;
        private readonly CancellationTokenSource stop = new CancellationTokenSource();
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = MaximumReplyBytes, RecursionLimit = 32 };
        private readonly byte[] buffer = new byte[4096];
        private readonly MemoryStream frame = new MemoryStream();
        private int sequence, readIndex, readEnd;
        private Thread worker;
        private long startTicks;
        private long finishTicks;
        private volatile Snapshot verified;
        private volatile string reason = "chrome_renderer_probe_timeout";
        private string appUrl, pageTarget, pageSession;
        private int pendingPageProbe, consecutivePageTimeouts;
        private long nextPageAction;
        private long pageCheckStart;
        private readonly List<long[]> pageChecks = new List<long[]>();
        private volatile int pageResponses, pageTimeouts;
        private volatile bool pageAvailable, pageSustained, pageInterrupted, pageStopped;
        private int viewportWidth, viewportHeight;
        private long captureAt;
        private volatile ViewportSnapshot captureViewport;
        private volatile bool viewportChanged, viewportUnavailable;

        private const string ViewportExpression = "(() => { let canvas = null; " +
            "try { if (typeof window.benchmarkStudioViewport === 'function') canvas = window.benchmarkStudioViewport(); } catch (_) {} " +
            "return { browserWidth: Math.round(innerWidth * devicePixelRatio), " +
            "browserHeight: Math.round(innerHeight * devicePixelRatio), canvas }; })()";

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool PeekNamedPipe(SafePipeHandle pipe, IntPtr buffer, uint bufferLength,
            IntPtr bytesRead, out uint available, IntPtr bytesLeftThisMessage);

        public ChromeRenderer()
        {
            requests = new AnonymousPipeServerStream(PipeDirection.Out, HandleInheritability.Inheritable, 4096);
            try { replies = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.Inheritable, 4096); }
            catch { requests.Dispose(); throw; }
        }

        public IntPtr[] ChildHandles
        {
            get { return new[] { requests.ClientSafePipeHandle.DangerousGetHandle(), replies.ClientSafePipeHandle.DangerousGetHandle() }; }
        }

        public string PipeSwitch
        {
            get { return "--remote-debugging-io-pipes=" + requests.GetClientHandleAsString() + "," + replies.GetClientHandleAsString(); }
        }

        public Snapshot Verified { get { return verified; } }
        public string Reason { get { return reason; } }
        public int LivenessResponses { get { return pageResponses; } }
        public int LivenessTimeouts { get { return pageTimeouts; } }
        public bool LivenessAvailable { get { return pageAvailable; } }
        public bool LivenessSustained { get { return pageSustained; } }
        public bool LivenessInterrupted { get { return pageInterrupted; } }
        public long[][] LivenessChecks { get { lock (pageChecks) return pageChecks.ToArray(); } }
        public ViewportSnapshot CaptureViewport { get { return captureViewport; } }
        public bool ViewportChanged { get { return viewportChanged; } }
        public bool ViewportUnavailable { get { return viewportUnavailable; } }

        private void RecordPageCheck(long boundary, bool replied)
        {
            lock (pageChecks) pageChecks.Add(new[] { (pageCheckStart - startTicks) * 1000 / Stopwatch.Frequency,
                (boundary - startTicks) * 1000 / Stopwatch.Frequency, replied ? 1L : 0L });
            // A timed-out request remains pending. Its next check starts at this deadline.
            pageCheckStart = boundary;
        }

        public void ChildStarted()
        {
            requests.DisposeLocalCopyOfClientHandle();
            replies.DisposeLocalCopyOfClientHandle();
        }

        public uint CaptureProcessId()
        {
            try
            {
                // At measurement end the renderer worker may still own the pipe.
                if (worker != null && !worker.Join(250)) return 0;
                return GpuPid(Command("SystemInfo.getProcessInfo", Stopwatch.GetTimestamp() + Stopwatch.Frequency / 2));
            }
            catch (Exception) { return 0; }
        }

        public ViewportSnapshot CheckViewport(string pageUrl)
        {
            if (worker != null) return null;
            appUrl = pageUrl;
            try { return ReadViewport(Stopwatch.GetTimestamp() + Stopwatch.Frequency / 2); }
            catch (Exception) { return null; }
        }

        public Snapshot CheckHardware()
        {
            if (worker != null) return null;
            try { return ReadSnapshot(Stopwatch.GetTimestamp() + Stopwatch.Frequency / 2); }
            catch (Exception) { return null; }
        }

        public void Start(long start, long finish, string pageUrl)
        {
            Start(start, finish, pageUrl, 0, 0, 0);
        }

        public void Start(long start, long finish, string pageUrl, int width, int height, long captureQpc)
        {
            startTicks = start;
            finishTicks = finish;
            appUrl = pageUrl;
            viewportWidth = width;
            viewportHeight = height;
            captureAt = captureQpc;
            nextPageAction = start;
            worker = new Thread(Collect) { IsBackground = true };
            worker.Start();
        }

        public void StopLiveness() { pageStopped = true; }

        private void Collect()
        {
            try
            {
                var duration = finishTicks - startTicks;
                var earlyAt = startTicks + Math.Min(duration / 4, Stopwatch.Frequency * 3 / 2);
                var lateAt = startTicks + duration * 3 / 4;
                var nextSnapshot = earlyAt;
                Snapshot early = null;
                while (!stop.IsCancellationRequested)
                {
                    var now = Stopwatch.GetTimestamp();
                    if (now >= finishTicks) return;
                    if (captureAt != 0 && now >= captureAt)
                    {
                        captureAt = 0;
                        try { captureViewport = ReadViewport(Math.Min(finishTicks, now + Stopwatch.Frequency / 2)); }
                        catch (Exception) { }
                        continue;
                    }
                    if (now >= nextSnapshot)
                    {
                        try
                        {
                            if (nextSnapshot == earlyAt) early = ReadSnapshot();
                            else VerifySnapshots(early, ReadSnapshot());
                            nextSnapshot = nextSnapshot == earlyAt ? lateAt : finishTicks;
                        }
                        catch (ProbeException error) { reason = error.Message; nextSnapshot = finishTicks; }
                        catch (TimeoutException) { reason = "chrome_renderer_probe_timeout"; nextSnapshot = finishTicks; }
                        continue;
                    }
                    var probing = !String.IsNullOrEmpty(appUrl) && !pageStopped && !pageInterrupted;
                    var nextWork = captureAt == 0 ? nextSnapshot : Math.Min(nextSnapshot, captureAt);
                    if (probing && now >= nextPageAction)
                    {
                        AdvancePageProbe(Math.Min(nextWork, finishTicks));
                        continue;
                    }
                    try
                    {
                        // GPU observations and the page probe share this private pipe on one worker.
                        var deadline = probing ? Math.Min(nextPageAction, nextWork) : nextWork;
                        ObservePageReply(ReadPacket(deadline));
                    }
                    catch (TimeoutException) { }
                }
            }
            catch (Exception)
            {
                if (verified == null) reason = "chrome_renderer_probe_unavailable";
                if (pageAvailable && !pageStopped) pageInterrupted = true;
                if (viewportWidth > 0) viewportUnavailable = true;
            }
        }

        private void VerifySnapshots(Snapshot early, Snapshot late)
        {
            if (early.VendorId != late.VendorId || early.DeviceId != late.DeviceId ||
                early.SubsystemId != late.SubsystemId || early.Revision != late.Revision ||
                early.GpuProcessId != late.GpuProcessId || !SameName(early.Name, late.Name))
                throw new ProbeException("chrome_renderer_unstable");
            verified = late;
        }

        private bool SamePage(IDictionary<string, object> target)
        {
            return String.Equals(Member(target, "type") as string, "page", StringComparison.Ordinal) &&
                String.Equals(Member(target, "url") as string, appUrl, StringComparison.Ordinal);
        }

        private void AttachPage(long deadline)
        {
            var response = Command("Target.getTargets", deadline);
            var targets = Member(response, "targetInfos") as object[];
            string candidate = null;
            if (targets != null)
            {
                foreach (var value in targets)
                {
                    var target = Object(value);
                    if (!SamePage(target)) continue;
                    if (candidate != null) throw new ProbeException("ambiguous page");
                    candidate = Member(target, "targetId") as string;
                }
            }
            if (String.IsNullOrEmpty(candidate)) throw new ProbeException("page unavailable");
            var attached = Command("Target.attachToTarget", deadline, new { targetId = candidate, flatten = true });
            var session = Member(attached, "sessionId") as string;
            if (String.IsNullOrEmpty(session)) throw new ProbeException("session unavailable");
            pageTarget = candidate;
            pageSession = session;
            pageAvailable = true;
        }

        private static bool ReadPixel(IDictionary<string, object> fields, string name, out int value)
        {
            var pixel = Member(fields, name);
            value = pixel is int ? (int)pixel : Int32.MinValue;
            return value >= -32768 && value <= 32768;
        }

        private static ViewportSnapshot ParseViewport(object value)
        {
            var fields = Object(value);
            var snapshot = new ViewportSnapshot { AtQpc = Stopwatch.GetTimestamp() };
            if (!ReadPixel(fields, "browserWidth", out snapshot.BrowserWidth) ||
                !ReadPixel(fields, "browserHeight", out snapshot.BrowserHeight)) return null;
            var canvas = Object(Member(fields, "canvas"));
            snapshot.CanvasAvailable = ReadPixel(canvas, "left", out snapshot.Left) &&
                ReadPixel(canvas, "top", out snapshot.Top) && ReadPixel(canvas, "width", out snapshot.Width) &&
                ReadPixel(canvas, "height", out snapshot.Height) && ReadPixel(canvas, "backingWidth", out snapshot.BackingWidth) &&
                ReadPixel(canvas, "backingHeight", out snapshot.BackingHeight);
            return snapshot;
        }

        private ViewportSnapshot ReadViewport(long deadline)
        {
            if (!pageAvailable) AttachPage(deadline);
            var result = Command("Runtime.evaluate", deadline, new { expression = ViewportExpression,
                returnByValue = true, silent = true }, pageSession);
            if (Member(result, "exceptionDetails") != null) return null;
            return ParseViewport(Member(Object(Member(result, "result")), "value"));
        }

        private void AdvancePageProbe(long nextSnapshot)
        {
            try
            {
                var now = Stopwatch.GetTimestamp();
                // Leave GPU attribution its normal sampling points and avoid end-of-window timeouts.
                if (nextSnapshot - now < Stopwatch.Frequency / 4)
                {
                    nextPageAction = nextSnapshot;
                    return;
                }
                var deadline = Math.Min(nextSnapshot, now + Stopwatch.Frequency / 2);
                if (!pageAvailable) AttachPage(deadline);
                if (pendingPageProbe == 0)
                {
                    if (finishTicks - now < Stopwatch.Frequency / 4) { nextPageAction = finishTicks; return; }
                    // A posted message needs the renderer's event loop and is independent of drawing or frame reports.
                    var value = viewportWidth > 0 ? ViewportExpression : "true";
                    var expression = "new Promise(resolve => { const c = new MessageChannel(); " +
                        "c.port1.onmessage = () => { c.port1.close(); c.port2.close(); resolve(" + value + "); }; c.port2.postMessage(null); })";
                    pageCheckStart = Stopwatch.GetTimestamp();
                    pendingPageProbe = Send("Runtime.evaluate", deadline, new
                    {
                        expression = expression, awaitPromise = true, returnByValue = true, silent = true
                    }, pageSession);
                }
                else
                {
                    // Confirm that the browser still knows this same attached page before counting a missed reply.
                    var response = Command("Target.getTargetInfo", deadline, new { targetId = pageTarget });
                    var target = Object(Member(response, "targetInfo"));
                    if (!SamePage(target) || !System.Object.Equals(Member(target, "attached"), true))
                        throw new ProbeException("page identity unavailable");
                    if (pendingPageProbe == 0 || pageInterrupted || pageStopped) return;
                    var checkedAt = Stopwatch.GetTimestamp();
                    if (checkedAt >= finishTicks) return;
                    RecordPageCheck(checkedAt, false);
                    pageTimeouts++;
                    if (viewportWidth > 0) viewportUnavailable = true;
                    if (++consecutivePageTimeouts >= 2) pageSustained = true;
                }
                // Leave one request pending throughout a stall instead of filling the renderer's queue.
                nextPageAction = Stopwatch.GetTimestamp() + Stopwatch.Frequency * 2;
            }
            catch (Exception)
            {
                if (pageAvailable) pageInterrupted = true;
                pageStopped = true;
                if (viewportWidth > 0) viewportUnavailable = true;
            }
        }

        private void ObservePageReply(IDictionary<string, object> packet)
        {
            var receivedAt = Stopwatch.GetTimestamp();
            if (!pageAvailable || pageStopped || pageInterrupted || receivedAt >= finishTicks) return;
            var method = Member(packet, "method") as string;
            if (method == "Target.detachedFromTarget" &&
                System.Object.Equals(Member(Object(Member(packet, "params")), "sessionId"), pageSession))
            {
                pageInterrupted = true;
                if (viewportWidth > 0) viewportUnavailable = true;
                return;
            }
            if (pendingPageProbe == 0 || UInt(Member(packet, "id")) != (uint)pendingPageProbe) return;
            var result = Object(Member(packet, "result"));
            var value = Member(Object(Member(result, "result")), "value");
            if (!System.Object.Equals(Member(packet, "sessionId"), pageSession) || Member(result, "exceptionDetails") != null ||
                (viewportWidth == 0 && !System.Object.Equals(value, true)))
            {
                pageInterrupted = true;
                if (viewportWidth > 0) viewportUnavailable = true;
                return;
            }
            if (viewportWidth > 0)
            {
                var viewport = ParseViewport(value);
                if (viewport == null || !viewport.CanvasAvailable) viewportUnavailable = true;
                else if (!viewport.MatchesCanvas(viewportWidth, viewportHeight)) viewportChanged = true;
            }
            pendingPageProbe = 0;
            RecordPageCheck(receivedAt, true);
            pageResponses++;
            consecutivePageTimeouts = 0;
            nextPageAction = Stopwatch.GetTimestamp() + Stopwatch.Frequency;
        }

        private Snapshot ReadSnapshot()
        {
            var deadline = Math.Min(finishTicks, Stopwatch.GetTimestamp() + Stopwatch.Frequency);
            var observed = ReadSnapshot(deadline);
            if (Stopwatch.GetTimestamp() >= finishTicks) throw new TimeoutException();
            observed.AtMs = (Stopwatch.GetTimestamp() - startTicks) * 1000 / Stopwatch.Frequency;
            return observed;
        }

        private Snapshot ReadSnapshot(long deadline)
        {
            var before = GpuPid(Command("SystemInfo.getProcessInfo", deadline));
            var observed = ReadHardware(Command("SystemInfo.getInfo", deadline));
            var after = GpuPid(Command("SystemInfo.getProcessInfo", deadline));
            CheckDeadline(deadline);
            if (before != after) throw new ProbeException("chrome_renderer_unstable");
            observed.GpuProcessId = before;
            return observed;
        }

        private int Send(string method, long deadline, object parameters = null, string session = null)
        {
            CheckDeadline(deadline);
            var id = ++sequence;
            // Chrome frames UTF-8 JSON over the inherited pipe with a zero byte.
            var command = new Dictionary<string, object> { { "id", id }, { "method", method } };
            if (parameters != null) command.Add("params", parameters);
            if (session != null) command.Add("sessionId", session);
            var message = Encoding.UTF8.GetBytes(json.Serialize(command) + "\0");
            requests.Write(message, 0, message.Length);
            return id;
        }

        private IDictionary<string, object> Command(string method, long deadline, object parameters = null, string session = null)
        {
            var id = Send(method, deadline, parameters, session);
            while (true)
            {
                var packet = ReadPacket(deadline);
                if (UInt(Member(packet, "id")) != (uint)id)
                {
                    ObservePageReply(packet);
                    continue;
                }
                var result = Object(Member(packet, "result"));
                if (result == null || (session != null && !System.Object.Equals(Member(packet, "sessionId"), session)))
                    throw new ProbeException("chrome_renderer_probe_unavailable");
                return result;
            }
        }

        private IDictionary<string, object> ReadPacket(long deadline)
        {
            return Object(json.DeserializeObject(ReadFrame(deadline)));
        }

        private string ReadFrame(long deadline)
        {
            while (true)
            {
                CheckDeadline(deadline);
                if (readIndex == readEnd)
                {
                    uint available;
                    if (!PeekNamedPipe(replies.SafePipeHandle, IntPtr.Zero, 0, IntPtr.Zero,
                            out available, IntPtr.Zero)) throw new IOException();
                    if (available == 0)
                    {
                        stop.Token.WaitHandle.WaitOne(15);
                        continue;
                    }
                    readIndex = 0;
                    readEnd = replies.Read(buffer, 0, (int)Math.Min(available, (uint)buffer.Length));
                    if (readEnd == 0) throw new EndOfStreamException();
                }
                var separator = Array.IndexOf<byte>(buffer, 0, readIndex, readEnd - readIndex);
                var count = (separator < 0 ? readEnd : separator) - readIndex;
                if (frame.Length + count > MaximumReplyBytes) throw new IOException();
                frame.Write(buffer, readIndex, count);
                readIndex += count;
                if (separator >= 0)
                {
                    readIndex++;
                    var message = Encoding.UTF8.GetString(frame.GetBuffer(), 0, (int)frame.Length);
                    frame.SetLength(0);
                    return message;
                }
            }
        }

        private void CheckDeadline(long deadline)
        {
            if (stop.IsCancellationRequested || Stopwatch.GetTimestamp() >= deadline) throw new TimeoutException();
        }

        private static uint GpuPid(IDictionary<string, object> response)
        {
            var processes = Member(response, "processInfo") as object[];
            uint pid = 0;
            if (processes != null)
            {
                foreach (var entry in processes)
                {
                    var item = Object(entry);
                    if (!String.Equals(Member(item, "type") as string, "GPU", StringComparison.OrdinalIgnoreCase)) continue;
                    if (pid != 0) throw new ProbeException("chrome_renderer_unstable");
                    pid = UInt(Member(item, "id"));
                    if (pid == 0) throw new ProbeException("chrome_renderer_probe_unavailable");
                }
            }
            if (pid == 0) throw new ProbeException("chrome_renderer_probe_unavailable");
            return pid;
        }

        private static Snapshot ReadHardware(IDictionary<string, object> response)
        {
            var gpu = Object(Member(response, "gpu"));
            var auxiliary = Object(Member(gpu, "auxAttributes"));
            var feature = Object(Member(gpu, "featureStatus"));
            var renderer = Member(auxiliary, "glRenderer") as string ?? String.Empty;
            var found = D3d11Renderer.Match(renderer);
            var devices = Member(gpu, "devices") as object[];
            if (!found.Success || devices == null || devices.Length == 0 ||
                !String.Equals(Member(feature, "gpu_compositing") as string, "enabled", StringComparison.Ordinal) ||
                !String.Equals(Member(feature, "rasterization") as string, "enabled", StringComparison.Ordinal))
                throw new ProbeException("chrome_renderer_unsupported");

            // CDP defines entry zero as the primary device. Its identity must agree with ANGLE.
            var primary = Object(devices[0]);
            var name = Member(primary, "deviceString") as string;
            var vendor = UInt(Member(primary, "vendorId"));
            var device = UInt(Member(primary, "deviceId"));
            var angleDevice = UInt32.Parse(found.Groups[2].Value, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture);
            if (vendor == 0 || vendor > UInt16.MaxValue || vendor == 0x1414 || device == 0 ||
                device != angleDevice || !SameName(name, found.Groups[1].Value))
                throw new ProbeException("chrome_renderer_unsupported");
            return new Snapshot
            {
                Name = name, VendorId = vendor, DeviceId = device,
                SubsystemId = UInt(Member(primary, "subSysId")), Revision = UInt(Member(primary, "revision"))
            };
        }

        private static IDictionary<string, object> Object(object value) { return value as IDictionary<string, object>; }

        private static object Member(IDictionary<string, object> item, string key)
        {
            object value;
            return item != null && item.TryGetValue(key, out value) ? value : null;
        }

        private static uint UInt(object value)
        {
            uint parsed;
            return UInt32.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), NumberStyles.None,
                CultureInfo.InvariantCulture, out parsed) ? parsed : 0;
        }

        private static bool SameName(string first, string second)
        {
            return first != null && second != null &&
                String.Equals(first.Trim(), second.Trim(), StringComparison.OrdinalIgnoreCase);
        }

        public void Dispose()
        {
            stop.Cancel();
            requests.Dispose();
            replies.Dispose();
            if (worker == null || worker.Join(250))
            {
                frame.Dispose();
                stop.Dispose();
            }
        }
    }
}
