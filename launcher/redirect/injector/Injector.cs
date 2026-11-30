// OGFN local launcher helper: starts the game suspended, loads the local
// redirect DLL into it, then resumes it. The game installation is not modified.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

internal static class Injector
{
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint MEM_COMMIT = 0x00001000;
    private const uint MEM_RESERVE = 0x00002000;
    private const uint PAGE_READWRITE = 0x04;
    private const uint INFINITE = 0xFFFFFFFF;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr VirtualAllocEx(IntPtr hProcess, IntPtr lpAddress, uint dwSize, uint flAllocationType, uint flProtect);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool WriteProcessMemory(IntPtr hProcess, IntPtr lpBaseAddress, byte[] lpBuffer, uint nSize, out IntPtr lpNumberOfBytesWritten);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Ansi)]
    private static extern IntPtr GetProcAddress(IntPtr hModule, string lpProcName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateRemoteThread(IntPtr hProcess, IntPtr lpThreadAttributes, uint dwStackSize, IntPtr lpStartAddress, IntPtr lpParameter, uint dwCreationFlags, IntPtr lpThreadId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenEvent(uint dwDesiredAccess, bool bInheritHandle, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeThread(IntPtr hThread, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr hThread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    private static string Quote(string value)
    {
        if (value.Length > 0 && value.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return value;
        var builder = new StringBuilder("\"");
        int backslashes = 0;
        foreach (char c in value)
        {
            if (c == '\\')
            {
                backslashes++;
                continue;
            }
            if (c == '"')
            {
                builder.Append('\\', backslashes * 2 + 1);
                builder.Append('"');
            }
            else
            {
                builder.Append('\\', backslashes);
                builder.Append(c);
            }
            backslashes = 0;
        }
        builder.Append('\\', backslashes * 2);
        builder.Append('"');
        return builder.ToString();
    }

    private static int Fail(string message)
    {
        Console.Error.WriteLine(message);
        return 2;
    }

    public static int Main(string[] args)
    {
        string dll = null;
        string exe = null;
        string cwd = null;
        int index = 0;
        for (; index < args.Length; index++)
        {
            if (args[index] == "--dll" && index + 1 < args.Length) dll = args[++index];
            else if (args[index] == "--exe" && index + 1 < args.Length) exe = args[++index];
            else if (args[index] == "--cwd" && index + 1 < args.Length) cwd = args[++index];
            else if (args[index] == "--") { index++; break; }
            else break;
        }

        if (string.IsNullOrEmpty(dll) || string.IsNullOrEmpty(exe) || !System.IO.File.Exists(dll) || !System.IO.File.Exists(exe))
            return Fail("usage: ogfn-launch --dll <redirect.dll> --exe <game.exe> --cwd <dir> -- <game args>");

        var commandLine = new StringBuilder(Quote(exe));
        for (int i = index; i < args.Length; i++) commandLine.Append(' ').Append(Quote(args[i]));

        var startup = new STARTUPINFO();
        startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        PROCESS_INFORMATION process;
        if (!CreateProcess(exe, commandLine, IntPtr.Zero, IntPtr.Zero, false, CREATE_SUSPENDED, IntPtr.Zero, cwd, ref startup, out process))
            return Fail("CreateProcess failed: " + Marshal.GetLastWin32Error());

        try
        {
            byte[] pathBytes = Encoding.Unicode.GetBytes(dll + "\0");
            IntPtr remote = VirtualAllocEx(process.hProcess, IntPtr.Zero, (uint)pathBytes.Length, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
            if (remote == IntPtr.Zero) throw new Exception("VirtualAllocEx failed: " + Marshal.GetLastWin32Error());

            IntPtr written;
            if (!WriteProcessMemory(process.hProcess, remote, pathBytes, (uint)pathBytes.Length, out written))
                throw new Exception("WriteProcessMemory failed: " + Marshal.GetLastWin32Error());

            IntPtr loadLibrary = GetProcAddress(GetModuleHandle("kernel32.dll"), "LoadLibraryW");
            if (loadLibrary == IntPtr.Zero) throw new Exception("LoadLibraryW not found");

            IntPtr thread = CreateRemoteThread(process.hProcess, IntPtr.Zero, 0, loadLibrary, remote, 0, IntPtr.Zero);
            if (thread == IntPtr.Zero) throw new Exception("CreateRemoteThread failed: " + Marshal.GetLastWin32Error());

            WaitForSingleObject(thread, 20000);
            uint module;
            GetExitCodeThread(thread, out module);
            CloseHandle(thread);
            if (module == 0) throw new Exception("LoadLibraryW returned NULL; the redirect DLL did not load");

            // Wait until the DLL has installed its hook, otherwise the game
            // can issue its first auth request before redirection is active.
            IntPtr ready = OpenEvent(0x00100000, false, "Local\\OGFN_RedirectReady");
            if (ready != IntPtr.Zero)
            {
                WaitForSingleObject(ready, 15000);
                CloseHandle(ready);
            }

            if (ResumeThread(process.hThread) == 0xFFFFFFFF) throw new Exception("ResumeThread failed: " + Marshal.GetLastWin32Error());
            Console.WriteLine("GAME_PID=" + process.dwProcessId);
            Console.Out.Flush();

            WaitForSingleObject(process.hProcess, INFINITE);
            uint exitCode;
            GetExitCodeProcess(process.hProcess, out exitCode);
            return unchecked((int)exitCode);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            TerminateProcess(process.hProcess, 3);
            return 2;
        }
        finally
        {
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
        }
    }
}
