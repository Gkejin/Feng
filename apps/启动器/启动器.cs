// 风的启动器：用户双击的、开始菜单和任务栏指向的都是它，几十 KB。
// 它只做三件事：带着参数起「程序」文件夹里的风；风备好新版以后，把整个「程序」文件夹换成新版；
// 新版起不来就换回旧版。「数据」文件夹它只读「运行\基座地址.json」这一个文件（换版本前请后台收手），不写不改。
// 用 Windows 自带的 .NET Framework 4 编译器编（scripts/build-launcher.mjs），只能用 C# 5 的写法。
// 下面几个文件夹名、文件名、参数和 apps/shell/src/portable-layout.ts 一致，改一边要改另一边，单测会对。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class Launcher
{
    private const string ProgramDirName = "程序";
    private const string StagedDirName = "程序.新";
    private const string PreviousDirName = "程序.旧";
    private const string BrokenDirName = "程序.坏";
    private const string MainExeName = "风.exe";
    private const string VersionFile = "版本.json";
    private const string ReadyMarker = ".更新就绪.json";
    private const string HealthyMarker = ".启动成功";
    private const string ResultFile = ".更新结果.json";
    private const string FinishUpdateArg = "--完成更新";
    private const string VerifyArg = "--更新完成";
    // 命令行动作只对当前这一份启动算数：转给新起的那一版会又查一遍更新、或一起来就退出。
    private const string UpdateArg = "--更新";
    private const string StartModeArgPrefix = "--启动档=";
    // 和外壳的 QUIT_ARG（apps/shell/main.ts）是同一个串：换版时请旧版自己退出，窗口关着、只剩后台的那份也收得到。
    private const string QuitArg = "--退出";
    private const string DataDirName = "数据";
    private const string RuntimeDirName = "运行";
    private const string AddressFile = "基座地址.json";
    private const string DataDirArgPrefix = "--数据目录=";
    private const string PreparePath = "/shutdown/prepare";
    private const string TokenHeader = "x-assistant-token";
    // 见到「启动成功」之后再守这么久才认健康：新版可能写完标记马上就崩，那一刻进程还在。
    private const int HealthySettleMs = 1000;

    private static string root;
    private static string logPath;

    [STAThread]
    private static int Main(string[] args)
    {
        // 从 8.3 短路径（ADMINI~1 这种）起时换成长路径，不然和进程报出来的长路径对不上，认不出风还开着。
        root = LongPath(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location));
        logPath = Path.Combine(Path.GetTempPath(), "风启动器.log");
        bool finish = Array.IndexOf(args, FinishUpdateArg) >= 0;
        List<string> pass = new List<string>();
        foreach (string arg in args)
        {
            // 和 apps/shell/src/portable-update.ts 的滤法一致：动作参数不带给换版后新起的这一版。
            if (arg == FinishUpdateArg || arg == VerifyArg || arg == UpdateArg || arg == QuitArg) continue;
            if (arg.StartsWith(StartModeArgPrefix, StringComparison.Ordinal)) continue;
            pass.Add(arg);
        }
        // 这一趟直接把程序起起来时要原样带上用户给的参数（--更新、--退出、--启动档=…）：
        // 根目录的 风.exe --更新 走到这里，滤掉了就变成「只开窗口、什么都不查」，命令行更新等于没有。
        List<string> startArgs = new List<string>();
        foreach (string arg in args)
        {
            if (arg == FinishUpdateArg || arg == VerifyArg) continue;
            startArgs.Add(arg);
        }
        Mutex mutex = null;
        bool owned = false;
        try
        {
            // 同一个便携文件夹同时只让一个启动器动文件夹；等不到锁就只起程序，不动文件夹。
            mutex = new Mutex(false, "Local\\FengLauncher-" + StableHash(root.ToLowerInvariant()));
            try { owned = mutex.WaitOne(TimeSpan.FromSeconds(finish ? 150 : 30)); }
            catch (AbandonedMutexException) { owned = true; }
            if (!owned)
            {
                Log("等不到启动器锁，只起程序");
                return StartNormal(startArgs);
            }
            // 换版前先认下风自己这一棵树（可执行文件在「程序」下的进程和它们的子孙）。
            // 风一退，它带起来的 cmd、node 就找不到爹了，只能靠这份名单认出是自己人。
            RememberWindTree(ProgramDir());
            Recover();
            // 用户点了「重启完成更新」，或者上次备好新版后没换就关了：这次先换再起。
            if (StagedReady() && (finish || AllExited(ProgramDir())))
            {
                return FinishUpdate(pass);
            }
            return StartNormal(startArgs);
        }
        catch (Exception error)
        {
            Log("启动器出错：" + error);
            ShowError("风没能启动：" + error.Message);
            return 1;
        }
        finally
        {
            if (mutex != null)
            {
                if (owned)
                {
                    try { mutex.ReleaseMutex(); } catch (ApplicationException) { }
                }
                mutex.Dispose();
            }
        }
    }

    private static string ProgramDir() { return Path.Combine(root, ProgramDirName); }
    private static string StagedDir() { return Path.Combine(root, StagedDirName); }
    private static string PreviousDir() { return Path.Combine(root, PreviousDirName); }
    private static string BrokenDir() { return Path.Combine(root, BrokenDirName); }

    private static bool StagedReady()
    {
        return File.Exists(Path.Combine(StagedDir(), ReadyMarker))
            && File.Exists(Path.Combine(StagedDir(), MainExeName));
    }

    // 每次启动先收拾上次留下的现场。「启动成功」留在验过的「程序」里，靠它分清两种「程序」「程序.旧」都在的情况：
    // 验过了，是上次删「程序.旧」时有文件被占着，这次接着删；没验过，是换完还没等到新版起来就断了电，换回旧版，风下次再备新版。
    // 「程序」没了、「程序.旧」还在，是换到一半断了电，先换回来；「程序.坏」是上次退回时没删成的，顺手删。
    private static void Recover()
    {
        bool hasProgram = Directory.Exists(ProgramDir());
        if (!hasProgram && Directory.Exists(PreviousDir()))
        {
            Log("程序文件夹不见了，旧版还在，先换回旧版");
            Move(PreviousDir(), ProgramDir());
        }
        else if (hasProgram && Directory.Exists(PreviousDir()))
        {
            if (File.Exists(Path.Combine(ProgramDir(), HealthyMarker)))
            {
                TryDeleteDir(PreviousDir());
            }
            else if (AllExited(ProgramDir()))
            {
                string from = VersionOf(PreviousDir());
                string to = VersionOf(ProgramDir());
                string toBuiltAt = BuiltAtOf(ProgramDir());
                Log("上次换完版本还没等到新版起来就断了，换回旧版：" + to + " → " + from);
                if (SwapBack())
                {
                    WriteResult("rolledBack", from, to, toBuiltAt, "上次换到新版后还没等到它起来就断了，已换回旧版");
                }
            }
        }
        if (Directory.Exists(BrokenDir())) TryDeleteDir(BrokenDir());
    }

    private static int FinishUpdate(List<string> pass)
    {
        string from = VersionOf(ProgramDir());
        string to = VersionOf(StagedDir());
        string toBuiltAt = BuiltAtOf(StagedDir());
        Log("开始换版本：" + from + " → " + to);
        // 先请后台收手（停领新活、在跑的轮次落盘），再等旧版自己退；到点还不退才强杀。
        AskBaseToStandDown(pass);
        int waitSeconds = Seconds("FENG_LAUNCHER_WAIT_SECONDS", 90);
        // 请旧版关停（WM_CLOSE）之后到点还不退的，等的时候每 10 秒记一次还剩谁，下次一眼看出卡在壳还是基座。
        if (!WaitAllExit(ProgramDir(), waitSeconds, true))
        {
            Log("旧版 " + waitSeconds + " 秒没退，超时强杀");
            KillAllUnder(ProgramDir());
            if (!WaitAllExit(ProgramDir(), 15))
            {
                WriteResult("notSwapped", from, to, toBuiltAt, "旧版 " + waitSeconds + " 秒没退，超时强杀也没结束，这次没换；把风关掉再打开，会接着换");
                Log("强杀之后还没退，不换");
                return 1;
            }
        }
        // 上次成功后没删掉的旧版，这次换之前先清掉；清不掉就不换，免得两份旧版叠在一起。
        if (Directory.Exists(PreviousDir())) TryDeleteDir(PreviousDir());
        if (Directory.Exists(PreviousDir()))
        {
            WriteResult("notSwapped", from, to, toBuiltAt, "上一版留下的「程序.旧」删不掉，这次没换");
            return StartNormal(pass);
        }
        // 风退了，但它带起来的脚本可能还站在「程序」里，那样这个文件夹改不了名；先清掉。
        // 占着「程序」的要不是风树里的（用户自己开着的 Marvis 这类），不杀也不换，免得动到用户在用的东西。
        string blocker = ClearStragglersIn(ProgramDir());
        if (blocker != null)
        {
            WriteResult("notSwapped", from, to, toBuiltAt, blocker);
            return StartNormal(pass);
        }
        bool hadProgram = Directory.Exists(ProgramDir());
        try
        {
            if (hadProgram) Move(ProgramDir(), PreviousDir());
            Move(StagedDir(), ProgramDir());
        }
        catch (Exception error)
        {
            Log("换文件夹没成：" + error.Message);
            if (!Directory.Exists(ProgramDir()) && Directory.Exists(PreviousDir())) Move(PreviousDir(), ProgramDir());
            WriteResult("notSwapped", from, to, toBuiltAt, "换程序文件夹没成：" + error.Message);
            return StartNormal(pass);
        }
        TryDeleteFile(Path.Combine(ProgramDir(), ReadyMarker));
        string healthy = Path.Combine(ProgramDir(), HealthyMarker);
        TryDeleteFile(healthy);
        List<string> verifyArgs = new List<string>(pass);
        verifyArgs.Add(VerifyArg);
        Process started = null;
        string reason;
        try
        {
            started = Start(verifyArgs);
            // 新换上的文件第一次运行会被本机安全软件逐个扫描：2026-12-09 实测同一份新版头一次起 113 秒、第二次 1.8 秒，
            // 等 90 秒就把好好的新版判成起不来换回去了；放宽到 300 秒，真起不来的照样换回。
            reason = WaitHealthy(started, healthy, Seconds("FENG_LAUNCHER_HEALTH_SECONDS", 300));
        }
        catch (Exception error)
        {
            reason = "新版起不来：" + error.Message;
        }
        if (reason == null)
        {
            // 「启动成功」留着，下次启动靠它认出这一版验过了；旧版这次删不干净的，下次启动接着删。
            TryDeleteDir(PreviousDir());
            Log("更新成功：" + from + " → " + to);
            return 0;
        }
        return RollBack(pass, from, to, toBuiltAt, reason, started, hadProgram);
    }

    // 把「程序」挪成「程序.坏」、「程序.旧」挪回「程序」；中途出错就尽量回到原样。换回来了返回 true。
    private static bool SwapBack()
    {
        // 外部程序占着的时候挪不动，这里照样往下走，让调用方按「换不回来」处理。
        ClearStragglersIn(ProgramDir());
        try
        {
            if (Directory.Exists(BrokenDir())) TryDeleteDir(BrokenDir());
            Move(ProgramDir(), BrokenDir());
        }
        catch (Exception error)
        {
            Log("挪开新版没成：" + error.Message);
            return false;
        }
        try
        {
            Move(PreviousDir(), ProgramDir());
        }
        catch (Exception error)
        {
            Log("把旧版挪回来没成：" + error.Message);
            try { Move(BrokenDir(), ProgramDir()); } catch (Exception again) { Log("新版也挪不回去：" + again.Message); }
            return false;
        }
        TryDeleteDir(BrokenDir());
        return true;
    }

    // 新版健康 = 进程还活着、而且写下了「启动成功」，两样都在才算。只有标记、进程已经没了的不算：
    // 那是写完标记就崩了，认成验过的话，下次启动会把「程序.旧」删掉，这份坏新版就再也换不回来。
    // 先判进程：一已经退出的，标记在也一律当没起来。
    private static string WaitHealthy(Process started, string marker, int seconds)
    {
        DateTime deadline = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < deadline)
        {
            if (started.HasExited) return ExitedReason(started);
            if (File.Exists(marker))
            {
                // 标记刚到、进程还在，也可能下一秒就退：再守一小会儿，确认它还活着才认健康。
                Thread.Sleep(HealthySettleMs);
                if (started.HasExited) return "新版写完「启动成功」就退出了（退出码 " + started.ExitCode + "）";
                return null;
            }
            Thread.Sleep(300);
        }
        if (started.HasExited) return ExitedReason(started);
        return File.Exists(marker) ? null : "新版 " + seconds + " 秒内没起来";
    }

    private static string ExitedReason(Process started)
    {
        return "新版一启动就退出了（退出码 " + started.ExitCode + "）";
    }

    private static int RollBack(List<string> pass, string from, string to, string toBuiltAt, string reason, Process started, bool hadProgram)
    {
        Log("新版没起来，换回旧版：" + reason);
        if (started != null) KillTree(started.Id);
        WaitAllExit(ProgramDir(), 15);
        if (!hadProgram || !Directory.Exists(PreviousDir()))
        {
            ShowError("风的新版没起来，也没有旧版可以换回：" + reason);
            return 1;
        }
        if (!SwapBack())
        {
            ShowError("风的新版没起来，换回旧版时也出错了：" + reason + "\n\n旁边的「程序.旧」就是旧版，把它改名成「程序」就能用。");
            return 1;
        }
        WriteResult("rolledBack", from, to, toBuiltAt, reason);
        StartNormal(pass);
        return 1;
    }

    private static int StartNormal(List<string> pass)
    {
        string exe = Path.Combine(ProgramDir(), MainExeName);
        if (!File.Exists(exe))
        {
            ShowError("找不到风的程序：" + exe + "\n\n重新下载风，把压缩包里的东西解压到这个文件夹就行，「数据」文件夹不用动。");
            return 2;
        }
        Start(pass);
        return 0;
    }

    private static Process Start(List<string> args)
    {
        ProcessStartInfo info = new ProcessStartInfo(Path.Combine(ProgramDir(), MainExeName), JoinArgs(args));
        info.WorkingDirectory = ProgramDir();
        info.UseShellExecute = false;
        return Process.Start(info);
    }

    // 从这个文件夹里起的进程（风的主进程和它带起的渲染、显卡进程）；读不到路径的别人的进程跳过。
    // 进程报出来的路径可能是短路径，两边都换成长路径再比。
    private static List<Process> RunningFrom(string dir)
    {
        string prefix = LongPath(Path.GetFullPath(dir)).TrimEnd('\\') + "\\";
        int self = Process.GetCurrentProcess().Id;
        List<Process> found = new List<Process>();
        foreach (Process process in Process.GetProcesses())
        {
            try
            {
                if (process.Id == self) continue;
                string file = LongPath(process.MainModule.FileName);
                if (file.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) found.Add(process);
            }
            catch (Exception) { }
        }
        return found;
    }

    // 主程序还在跑时 Windows 不让独占打开它：枚举进程漏看了，这一道也能挡住。
    private static bool MainExeInUse(string dir)
    {
        string exe = Path.Combine(dir, MainExeName);
        if (!File.Exists(exe)) return false;
        try
        {
            using (FileStream stream = File.Open(exe, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { }
            return false;
        }
        catch (IOException) { return true; }
        catch (UnauthorizedAccessException) { return true; }
    }

    private static bool AllExited(string dir)
    {
        return RunningFrom(dir).Count == 0 && !MainExeInUse(dir);
    }

    // 等「程序」里的风全退。noteRemaining 为真时（请旧版关停之后）每 10 秒记一行还剩哪些风进程、
    // 各自有没有窗口：有窗口的是外壳，没窗口的多半是基座，下次超时强杀前能分清卡在哪一段。
    private static bool WaitAllExit(string dir, int seconds, bool noteRemaining = false)
    {
        DateTime deadline = DateTime.UtcNow.AddSeconds(seconds);
        int reportSeconds = Seconds("FENG_LAUNCHER_REPORT_SECONDS", 10);
        DateTime nextNote = DateTime.UtcNow.AddSeconds(reportSeconds);
        while (DateTime.UtcNow < deadline)
        {
            if (AllExited(dir)) return true;
            if (noteRemaining && DateTime.UtcNow >= nextNote)
            {
                Log("还在等旧版退：" + RemainingWind(dir));
                nextNote = DateTime.UtcNow.AddSeconds(reportSeconds);
            }
            Thread.Sleep(300);
        }
        return AllExited(dir);
    }

    // 「pid 1234 风 有窗口；pid 5678 风 没窗口」。名字、窗口读不到就照实写，别让一行日志把整段等待吞掉。
    private static string RemainingWind(string dir)
    {
        List<string> parts = new List<string>();
        foreach (Process process in RunningFrom(dir))
        {
            string name = "读不到名字";
            bool window = false;
            try { name = process.ProcessName; } catch (Exception) { }
            try { window = process.MainWindowHandle != IntPtr.Zero; } catch (Exception) { }
            parts.Add("pid " + process.Id + " " + name + (window ? " 有窗口" : " 没窗口"));
        }
        if (parts.Count == 0) parts.Add("枚举不到进程，主程序文件还被占着");
        return string.Join("；", parts);
    }

    // 把「程序」当工作目录的进程。风退出后，它带起来的脚本（cmd、node、powershell）可能还站在里面；
    // 这种进程按可执行文件路径找不出来，但 Windows 会因为它不让改「程序」的名字（报「另一个进程正在使用此文件」）。
    // 这里面也可能有用户在用的别的程序，所以按可执行文件路径找出来的只是候选，谁是自己人由 InWindTree 定。
    private static List<Process> CwdIn(string dir)
    {
        string prefix = LongPath(Path.GetFullPath(dir)).TrimEnd('\\') + "\\";
        int self = Process.GetCurrentProcess().Id;
        List<Process> found = new List<Process>();
        foreach (Process process in Process.GetProcesses())
        {
            try
            {
                if (process.Id == self) continue;
                string cwd = WorkingDirOf(process.Id);
                if (cwd == null || cwd.Length == 0) continue;
                if ((LongPath(cwd).TrimEnd('\\') + "\\").StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) found.Add(process);
            }
            catch (Exception) { }
        }
        return found;
    }

    // 风树里记下的进程：可执行文件在「程序」下的，加上它们的子孙（换版前记一次，见 RememberWindTree）。
    private static readonly HashSet<int> windPids = new HashSet<int>();

    // 换版前先认下风这一棵树：可执行文件在「程序」下的是根，按父进程号把子孙一层层加进来。
    // 风退了以后子进程的父进程号还留着（指向已经不在的风），但那时没法再问「你爹是谁」，
    // 所以趁风还开着的时候先记下来；用户自己开的程序不在这棵树里，永远不进来。
    private static void RememberWindTree(string dir)
    {
        windPids.Clear();
        Dictionary<int, int> parentOf = new Dictionary<int, int>();
        foreach (Process process in Process.GetProcesses())
        {
            try { parentOf[process.Id] = ParentOf(process.Id); }
            catch (Exception) { }
        }
        foreach (Process process in RunningFrom(dir)) windPids.Add(process.Id);
        bool grew = true;
        while (grew)
        {
            grew = false;
            foreach (KeyValuePair<int, int> pair in parentOf)
            {
                if (windPids.Contains(pair.Key) || !windPids.Contains(pair.Value)) continue;
                windPids.Add(pair.Key);
                grew = true;
            }
        }
    }

    private static int ParentOf(int pid)
    {
        IntPtr handle = OpenProcess(0x0410, false, pid);
        if (handle == IntPtr.Zero) return 0;
        try
        {
            ProcessBasicInformation info = new ProcessBasicInformation();
            int written;
            if (NtQueryInformationProcess(handle, 0, ref info, Marshal.SizeOf(typeof(ProcessBasicInformation)), out written) != 0) return 0;
            return info.InheritedFromUniqueProcessId.ToInt32();
        }
        catch (Exception) { return 0; }
        finally { CloseHandle(handle); }
    }

    // 这个进程属不属于风自己：可执行文件在「程序」下，或者换版前记下的风树里有它。
    private static bool InWindTree(Process process, string dir)
    {
        if (windPids.Contains(process.Id)) return true;
        try
        {
            string prefix = LongPath(Path.GetFullPath(dir)).TrimEnd('\\') + "\\";
            return LongPath(process.MainModule.FileName).StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception) { return false; }
    }

    // 换版前把风自己留下的进程清掉，最多等 5 秒让它们退干净；到点还在就当占用，把名字 pid 交回去，这次不换。
    // 占着「程序」的要不是风树里的（用户自己开着的程序），一个都不动，把「名字 pid」交回去：这次不换。
    private static string ClearStragglersIn(string dir)
    {
        DateTime deadline = DateTime.UtcNow.AddSeconds(5);
        while (true)
        {
            List<Process> ours = new List<Process>();
            List<Process> others = new List<Process>();
            foreach (Process process in CwdIn(dir))
            {
                if (InWindTree(process, dir)) ours.Add(process);
                else others.Add(process);
            }
            foreach (Process process in ours)
            {
                Log("「程序」被占着：pid " + process.Id + " " + process.ProcessName + " 的工作目录就在「程序」里，先结束它");
                try { process.Kill(); } catch (Exception error) { Log("结束 pid " + process.Id + " 没成：" + error.Message); }
            }
            if (others.Count > 0)
            {
                StringBuilder names = new StringBuilder();
                foreach (Process process in others)
                {
                    if (names.Length > 0) names.Append('、');
                    names.Append(process.ProcessName).Append(' ').Append(process.Id);
                }
                string blocker = "「程序」被外部程序占着：" + names;
                Log(blocker);
                return blocker;
            }
            if (ours.Count == 0) return null;
            if (DateTime.UtcNow >= deadline)
            {
                StringBuilder names = new StringBuilder();
                foreach (Process process in ours)
                {
                    if (names.Length > 0) names.Append('、');
                    names.Append(process.ProcessName).Append(' ').Append(process.Id);
                }
                string blocker = "「程序」被风自己的残留进程占着：" + names;
                Log(blocker);
                return blocker;
            }
            Thread.Sleep(300);
        }
    }

    // 别的进程不报自己的工作目录，只能读它的 PEB：先按 64 位布局读，读不出来再按 32 位布局读。
    private static string WorkingDirOf(int pid)
    {
        IntPtr handle = OpenProcess(0x0410, false, pid);
        if (handle == IntPtr.Zero) return null;
        try
        {
            ProcessBasicInformation info = new ProcessBasicInformation();
            int written;
            if (NtQueryInformationProcess(handle, 0, ref info, Marshal.SizeOf(typeof(ProcessBasicInformation)), out written) != 0) return null;
            if (info.PebBaseAddress == IntPtr.Zero) return null;
            string path = ReadWorkingDir(handle, info.PebBaseAddress, 0x20, 0x38, true);
            if (path == null || path.Length == 0) path = ReadWorkingDir(handle, info.PebBaseAddress, 0x10, 0x24, false);
            return path;
        }
        catch (Exception) { return null; }
        finally { CloseHandle(handle); }
    }

    private static string ReadWorkingDir(IntPtr handle, IntPtr peb, int parametersOffset, int currentDirOffset, bool wide)
    {
        IntPtr read;
        int pointerSize = wide ? 8 : 4;
        byte[] pointer = new byte[8];
        if (!ReadProcessMemory(handle, Offset(peb, parametersOffset), pointer, pointerSize, out read)) return null;
        long parameters = wide ? BitConverter.ToInt64(pointer, 0) : BitConverter.ToInt32(pointer, 0);
        if (parameters == 0) return null;
        byte[] currentDir = new byte[16];
        if (!ReadProcessMemory(handle, new IntPtr(parameters + currentDirOffset), currentDir, pointerSize + 8, out read)) return null;
        int length = BitConverter.ToInt16(currentDir, 0);
        long buffer = wide ? BitConverter.ToInt64(currentDir, 8) : BitConverter.ToInt32(currentDir, 4);
        if (length <= 0 || buffer == 0) return null;
        byte[] text = new byte[length];
        if (!ReadProcessMemory(handle, new IntPtr(buffer), text, length, out read)) return null;
        return Encoding.Unicode.GetString(text);
    }

    private static IntPtr Offset(IntPtr pointer, int offset)
    {
        return new IntPtr(pointer.ToInt64() + offset);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessBasicInformation
    {
        public IntPtr Reserved1;
        public IntPtr PebBaseAddress;
        public IntPtr Reserved2a;
        public IntPtr Reserved2b;
        public IntPtr UniqueProcessId;
        public IntPtr InheritedFromUniqueProcessId;
    }

    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, ref ProcessBasicInformation info, int size, out int written);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(int access, bool inherit, int pid);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ReadProcessMemory(IntPtr handle, IntPtr address, byte[] buffer, int size, out IntPtr read);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    // 换版本前先请后台收手：数据文件夹的「运行\基座地址.json」里有端口、令牌和 pid。
    // 读不到地址、pid 已经退了、令牌不对都照原来的流程走，不挡换版。
    private static void AskBaseToStandDown(List<string> pass)
    {
        string file = Path.Combine(DataDirOf(pass), RuntimeDirName, AddressFile);
        string port;
        string token;
        string version;
        int pid;
        if (!ReadAddress(file, out port, out token, out version, out pid))
        {
            Log("读不到后台地址 " + file + "，照原来的流程走");
            return;
        }
        if (!Alive(pid))
        {
            Log("地址里的后台（pid " + pid + "）已经退了，不用请它收手");
            return;
        }
        int running;
        if (!PrepareShutdown(port, token, out running))
        {
            Log("请后台（pid " + pid + "）收手没成，照原来的流程走");
            return;
        }
        Log("请后台收手：版本 " + version + "，在跑的会话 " + running + " 个");
        RequestNormalStop();
    }

    // 数据文件夹：风带着 --数据目录= 起来就照它，没带就是便携根目录下的「数据」。
    private static string DataDirOf(List<string> pass)
    {
        foreach (string arg in pass)
        {
            if (arg.StartsWith(DataDirArgPrefix, StringComparison.Ordinal))
            {
                string value = arg.Substring(DataDirArgPrefix.Length).Trim().TrimEnd('\\');
                if (value.Length > 0) return value;
            }
        }
        return Path.Combine(root, DataDirName);
    }

    // 地址文件是基座写的扁平 JSON，按字段名取值就够；端口、令牌、pid 缺一个都当读不到。
    private static bool ReadAddress(string file, out string port, out string token, out string version, out int pid)
    {
        port = "";
        token = "";
        version = "";
        pid = 0;
        string text;
        try { text = File.ReadAllText(file, Encoding.UTF8); }
        catch (Exception) { return false; }
        Match portMatch = Regex.Match(text, "\"port\"\\s*:\\s*(\\d+)");
        Match tokenMatch = Regex.Match(text, "\"token\"\\s*:\\s*\"([^\"]*)\"");
        Match pidMatch = Regex.Match(text, "\"pid\"\\s*:\\s*(\\d+)");
        if (!portMatch.Success || !tokenMatch.Success || !pidMatch.Success) return false;
        if (tokenMatch.Groups[1].Value.Length == 0) return false;
        int parsed;
        if (!int.TryParse(pidMatch.Groups[1].Value, out parsed)) return false;
        port = portMatch.Groups[1].Value;
        token = tokenMatch.Groups[1].Value;
        pid = parsed;
        Match versionMatch = Regex.Match(text, "\"version\"\\s*:\\s*\"([^\"]*)\"");
        version = versionMatch.Success ? versionMatch.Groups[1].Value : "未知版本";
        return pid > 0;
    }

    private static bool Alive(int pid)
    {
        try
        {
            Process process = Process.GetProcessById(pid);
            return !process.HasExited;
        }
        catch (Exception) { return false; }
    }

    // 带令牌 POST /shutdown/prepare：基座广播准备关停，派活停领新活，回还在跑的会话数。
    // 令牌不对（401）、连不上、回的不是 200 都算没成，返回 false，调用方照原来的流程走。
    private static bool PrepareShutdown(string port, string token, out int runningSessions)
    {
        runningSessions = 0;
        HttpWebResponse response = null;
        try
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + PreparePath);
            request.Method = "POST";
            // 本机回环不走系统代理，也不跟着代理设置绕远路。
            request.Proxy = null;
            request.Timeout = 10000;
            request.ReadWriteTimeout = 10000;
            request.ContentLength = 0;
            request.Headers[TokenHeader] = token;
            response = (HttpWebResponse)request.GetResponse();
            string body;
            using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
            {
                body = reader.ReadToEnd();
            }
            Match match = Regex.Match(body, "\"runningSessions\"\\s*:\\s*(\\d+)");
            int count;
            if (match.Success && int.TryParse(match.Groups[1].Value, out count)) runningSessions = count;
            return true;
        }
        catch (WebException error)
        {
            HttpWebResponse failed = error.Response as HttpWebResponse;
            if (failed != null)
            {
                int status = (int)failed.StatusCode;
                failed.Close();
                Log("后台不收手：HTTP " + status + (status == 401 ? "（令牌不对）" : ""));
            }
            else
            {
                Log("连不上后台：" + error.Message);
            }
            return false;
        }
        catch (Exception error)
        {
            Log("请后台收手出错：" + error.Message);
            return false;
        }
        finally
        {
            if (response != null) response.Close();
        }
    }

    // 请它按正常路径退出。基座收关停只有两条路：窗口壳经 parentPort 发的关停消息（只对壳自己拉起的基座有用）、
    // SIGTERM。Windows 上跨进程发不了信号（Node 把外面来的 SIGTERM 直接当强杀），所以照用户点窗口右上角那条路：
    // 给「程序」里带窗口的进程发 WM_CLOSE，壳走它自己的退出路径，基座收手、落盘、再退。
    // 窗口关着、只剩后台的风没有窗口可收 WM_CLOSE（2026-12-09 日志里连着「风 没窗口」，然后等满时限强杀），
    // 所以发完关停消息的同一步再起一次 程序\风.exe --退出：这份拿不到单实例锁，把请求交给开着的那份，
    // 壳认出参数就走自己的退出路径；这份自己马上退，不等它。
    private static void RequestNormalStop()
    {
        int sent = 0;
        foreach (Process process in RunningFrom(ProgramDir()))
        {
            try { if (process.CloseMainWindow()) sent++; }
            catch (Exception) { }
        }
        Log(sent > 0
            ? "请旧版正常关停：给 " + sent + " 个窗口发了关停消息"
            : "旧版没有窗口接关停消息，再起一次请它退出");
        AskShellToQuit();
    }

    // 起一次 程序\风.exe --退出：隐藏窗口、不等它退，成没成都只记一行日志，不挡换版。
    private static void AskShellToQuit()
    {
        string exe = Path.Combine(ProgramDir(), MainExeName);
        if (!File.Exists(exe))
        {
            Log("找不到 " + exe + "，没法请旧版退出");
            return;
        }
        try
        {
            ProcessStartInfo info = new ProcessStartInfo(exe, QuitArg);
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            Process.Start(info);
            Log("请旧版退出：起了一次 " + MainExeName + " " + QuitArg);
        }
        catch (Exception error) { Log("请旧版退出没成：" + error.Message); }
    }

    // 超时强杀：先按进程树结束，再把还从「程序」里跑着的收一遍。
    private static void KillAllUnder(string dir)
    {
        foreach (Process process in RunningFrom(dir)) KillTree(process.Id);
        foreach (Process left in RunningFrom(dir))
        {
            try { left.Kill(); } catch (Exception) { }
        }
    }

    private static void KillTree(int pid)
    {
        try
        {
            ProcessStartInfo info = new ProcessStartInfo("taskkill", "/PID " + pid + " /T /F");
            info.CreateNoWindow = true;
            info.UseShellExecute = false;
            Process killer = Process.Start(info);
            killer.WaitForExit(10000);
        }
        catch (Exception error) { Log("结束新版进程没成：" + error.Message); }
        foreach (Process left in RunningFrom(ProgramDir()))
        {
            try { left.Kill(); } catch (Exception) { }
        }
    }

    // 刚解压出来的程序常被杀毒软件扫着，改名会短暂失败：默认最多重试 30 秒（FENG_LAUNCHER_MOVE_SECONDS 可调）。
    // 一直挪不动就把试了几次、最后什么错写进日志，别只留一句「另一个进程正在使用此文件」。
    private static void Move(string from, string to)
    {
        int seconds = Seconds("FENG_LAUNCHER_MOVE_SECONDS", 30);
        int attempts = seconds * 4;
        Exception last = null;
        for (int attempt = 0; attempt < attempts; attempt++)
        {
            try { Directory.Move(from, to); return; }
            catch (IOException error) { last = error; }
            catch (UnauthorizedAccessException error) { last = error; }
            Thread.Sleep(250);
        }
        Log("挪不动 " + from + " → " + to + "：" + last.Message + "（" + seconds + " 秒里试了 " + attempts + " 次）");
        throw last;
    }

    private static void TryDeleteDir(string dir)
    {
        for (int attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                if (!Directory.Exists(dir)) return;
                Directory.Delete(dir, true);
                return;
            }
            catch (Exception error)
            {
                if (attempt == 2) Log("删不掉 " + dir + "：" + error.Message);
                Thread.Sleep(500);
            }
        }
    }

    private static void TryDeleteFile(string file)
    {
        try { if (File.Exists(file)) File.Delete(file); } catch (Exception error) { Log("删不掉 " + file + "：" + error.Message); }
    }

    private static string VersionOf(string dir)
    {
        string value = FieldOf(dir, "version");
        return value == "" ? "未知版本" : value;
    }

    private static string BuiltAtOf(string dir)
    {
        return FieldOf(dir, "builtAt");
    }

    // 版本.json 是打包脚本写的扁平 JSON，按字段名取字符串值就够；读不到给空串。
    private static string FieldOf(string dir, string field)
    {
        try
        {
            string text = File.ReadAllText(Path.Combine(dir, VersionFile), Encoding.UTF8);
            Match match = Regex.Match(text, "\"" + field + "\"\\s*:\\s*\"([^\"]*)\"");
            return match.Success ? match.Groups[1].Value : "";
        }
        catch (Exception) { return ""; }
    }

    // 只在没换成时写，写进起来的那一版的「程序」：起来的风读它，在界面上说清这次为什么没更新。
    // kind：rolledBack 是新版起不来、换回了旧版，风不再自动装同一份；notSwapped 是这次没换，备好的新版还在，下次接着换。
    private static void WriteResult(string kind, string from, string to, string toBuiltAt, string reason)
    {
        try
        {
            string json = "{\n  \"kind\": \"" + kind
                + "\",\n  \"from\": \"" + Escape(from)
                + "\",\n  \"to\": \"" + Escape(to)
                + "\",\n  \"toBuiltAt\": \"" + Escape(toBuiltAt)
                + "\",\n  \"reason\": \"" + Escape(reason)
                + "\",\n  \"at\": \"" + DateTime.UtcNow.ToString("o")
                + "\"\n}\n";
            File.WriteAllText(Path.Combine(ProgramDir(), ResultFile), json, new UTF8Encoding(false));
        }
        catch (Exception error) { Log("写更新结果没成：" + error.Message); }
    }

    private static string Escape(string value)
    {
        StringBuilder builder = new StringBuilder();
        foreach (char c in value ?? "")
        {
            if (c == '\\' || c == '"') { builder.Append('\\').Append(c); }
            else if (c < ' ') { builder.Append("\\u").Append(((int)c).ToString("x4")); }
            else { builder.Append(c); }
        }
        return builder.ToString();
    }

    // Windows 命令行的引号规则：带空格或引号的参数加引号，引号前的反斜杠成对转义。
    private static string JoinArgs(List<string> args)
    {
        StringBuilder line = new StringBuilder();
        foreach (string arg in args)
        {
            if (line.Length > 0) line.Append(' ');
            line.Append(Quote(arg));
        }
        return line.ToString();
    }

    private static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0) return arg;
        StringBuilder builder = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { builder.Append('\\', slashes * 2 + 1).Append('"'); slashes = 0; continue; }
            builder.Append('\\', slashes).Append(c);
            slashes = 0;
        }
        builder.Append('\\', slashes * 2).Append('"');
        return builder.ToString();
    }

    // 测试用环境变量把等待时间调短；平时用默认值。
    private static int Seconds(string name, int fallback)
    {
        int value;
        string raw = Environment.GetEnvironmentVariable(name);
        return raw != null && int.TryParse(raw, out value) && value > 0 ? value : fallback;
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    private static extern uint GetLongPathName(string shortPath, StringBuilder longPath, uint bufferSize);

    private static string LongPath(string path)
    {
        StringBuilder buffer = new StringBuilder(1024);
        uint length = GetLongPathName(path, buffer, (uint)buffer.Capacity);
        return length > 0 && length < buffer.Capacity ? buffer.ToString() : path;
    }

    private static string StableHash(string text)
    {
        uint hash = 2166136261;
        foreach (char c in text)
        {
            hash ^= c;
            hash *= 16777619;
        }
        return hash.ToString("x8");
    }

    private static void Log(string message)
    {
        try
        {
            FileInfo info = new FileInfo(logPath);
            if (info.Exists && info.Length > 512 * 1024) info.Delete();
            File.AppendAllText(logPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " [" + root + "] " + message + "\r\n", Encoding.UTF8);
        }
        catch (Exception) { }
    }

    private static void ShowError(string message)
    {
        Log(message);
        if (Environment.GetEnvironmentVariable("FENG_LAUNCHER_NO_DIALOG") == "1") return;
        MessageBox.Show(message, "风", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }
}
