// 风的启动器：用户双击的、开始菜单和任务栏指向的都是它，几十 KB。
// 它只做三件事：带着参数起「程序」文件夹里的风；风备好新版以后，把整个「程序」文件夹换成新版；
// 新版起不来就换回旧版。「数据」文件夹它从头到尾不碰。
// 用 Windows 自带的 .NET Framework 4 编译器编（scripts/build-launcher.mjs），只能用 C# 5 的写法。
// 下面几个文件夹名、文件名、参数和 apps/shell/src/portable-layout.ts 一致，改一边要改另一边，单测会对。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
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
            if (arg != FinishUpdateArg && arg != VerifyArg) pass.Add(arg);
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
                return StartNormal(pass);
            }
            Recover();
            // 用户点了「重启完成更新」，或者上次备好新版后没换就关了：这次先换再起。
            if (StagedReady() && (finish || AllExited(ProgramDir())))
            {
                return FinishUpdate(pass);
            }
            return StartNormal(pass);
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
        if (!WaitAllExit(ProgramDir(), Seconds("FENG_LAUNCHER_WAIT_SECONDS", 60)))
        {
            WriteResult("notSwapped", from, to, toBuiltAt, "旧版一分钟内没有退出，这次没换；把风关掉再打开，会接着换");
            Log("旧版没退出，不换");
            return 1;
        }
        // 上次成功后没删掉的旧版，这次换之前先清掉；清不掉就不换，免得两份旧版叠在一起。
        if (Directory.Exists(PreviousDir())) TryDeleteDir(PreviousDir());
        if (Directory.Exists(PreviousDir()))
        {
            WriteResult("notSwapped", from, to, toBuiltAt, "上一版留下的「程序.旧」删不掉，这次没换");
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
            reason = WaitHealthy(started, healthy, Seconds("FENG_LAUNCHER_HEALTH_SECONDS", 90));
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

    private static string WaitHealthy(Process started, string marker, int seconds)
    {
        DateTime deadline = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < deadline)
        {
            if (File.Exists(marker)) return null;
            if (started.HasExited)
            {
                if (File.Exists(marker)) return null;
                return "新版一启动就退出了（退出码 " + started.ExitCode + "）";
            }
            Thread.Sleep(300);
        }
        return File.Exists(marker) ? null : "新版 " + seconds + " 秒内没起来";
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

    private static bool WaitAllExit(string dir, int seconds)
    {
        DateTime deadline = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < deadline)
        {
            if (AllExited(dir)) return true;
            Thread.Sleep(300);
        }
        return AllExited(dir);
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

    // 刚解压出来的程序常被杀毒软件扫着，改名会短暂失败：最多重试 5 秒。
    private static void Move(string from, string to)
    {
        Exception last = null;
        for (int attempt = 0; attempt < 20; attempt++)
        {
            try { Directory.Move(from, to); return; }
            catch (IOException error) { last = error; }
            catch (UnauthorizedAccessException error) { last = error; }
            Thread.Sleep(250);
        }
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
