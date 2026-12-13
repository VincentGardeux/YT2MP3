using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

// Chrome opens one native port per download. Only framed JSON goes to stdout.
internal static class Host
{
    private static readonly BinaryReader Input = new BinaryReader(Console.OpenStandardInput());
    private static readonly BinaryWriter Output = new BinaryWriter(Console.OpenStandardOutput());
    private static readonly string Bin = AppDomain.CurrentDomain.BaseDirectory;
    private static readonly string Preference = Path.Combine(
        Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "YT2MP3", "destination.txt");

    private sealed class Request
    {
        public string action { get; set; }
        public string id { get; set; }
        public string format { get; set; }
        public string quality { get; set; }
    }

    private static Request Read()
    {
        int length = Input.ReadInt32();
        if (length < 1 || length > 4096) throw new InvalidDataException("Invalid message size.");
        byte[] bytes = Input.ReadBytes(length);
        if (bytes.Length != length) throw new EndOfStreamException();
        return new JavaScriptSerializer().Deserialize<Request>(Encoding.UTF8.GetString(bytes));
    }

    private static void Send(object message)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(message));
        lock (Output)
        {
            Output.Write(bytes.Length);
            Output.Write(bytes);
            Output.Flush();
        }
    }

    [DllImport("shell32.dll")]
    private static extern int SHGetKnownFolderPath(ref Guid folder, uint flags, IntPtr token,
        [MarshalAs(UnmanagedType.LPWStr)] out string path);

    private static string DefaultDestination()
    {
        Guid downloads = new Guid("374DE290-123F-4565-9164-39C4925E467B");
        string path;
        Marshal.ThrowExceptionForHR(SHGetKnownFolderPath(ref downloads, 0, IntPtr.Zero, out path));
        return Path.Combine(path, "YT2MP3");
    }

    private static string SavedDestination()
    {
        return File.Exists(Preference) ? File.ReadAllText(Preference) : null;
    }

    private static string Destination()
    {
        string saved = SavedDestination();
        if (saved == null) return Directory.CreateDirectory(DefaultDestination()).FullName;
        if (!Directory.Exists(saved))
            throw new DirectoryNotFoundException("The saved folder is unavailable. Reconnect the drive or choose another folder.");
        return saved;
    }

    private static object ConfigureDestination(string action)
    {
        // Only a selection made in the native dialog can set a custom path.
        if (action == "chooseDestination")
        {
            string selected = FolderPicker.Choose(SavedDestination() ?? DefaultDestination());
            if (selected != null)
            {
                string probe = Path.Combine(selected, Path.GetRandomFileName());
                using (new FileStream(probe, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                    4096, FileOptions.DeleteOnClose)) { }
                Directory.CreateDirectory(Path.GetDirectoryName(Preference));
                File.WriteAllText(Preference, selected);
            }
        }
        else if (action == "resetDestination" && File.Exists(Preference))
        {
            File.Delete(Preference);
        }

        string saved = SavedDestination();
        return new { state = "destination", path = saved ?? DefaultDestination(), custom = saved != null };
    }

    private static string Arguments(Request request)
    {
        if (request.action != "download" || !Regex.IsMatch(request.id ?? "", @"\A[A-Za-z0-9_-]{11}\z"))
            throw new InvalidDataException("Invalid YouTube video ID.");

        string options;
        string quality = request.quality;
        if (request.format == "mp3" && (quality == "128" || quality == "192" || quality == "320"))
        {
            options = "-f ba/b -x --audio-format mp3 --audio-quality " + quality + "K"
                + " --convert-thumbnails jpg --embed-thumbnail";
        }
        else if (request.format == "mp4" && (quality == "720" || quality == "1080" || quality == "best"))
        {
            string cap = quality == "best" ? "" : "[height<=" + quality + "]";
            options = "-f bv" + cap + "+ba/b" + cap
                + " -S res,vcodec:h264,acodec:aac --merge-output-format mp4 --remux-video mp4";
        }
        else throw new InvalidDataException("Unsupported format or quality.");

        return "--ignore-config --no-plugin-dirs --no-playlist --no-remote-components "
            + "--match-filters \"!is_live\" --windows-filenames --no-overwrites "
            + "--quiet --no-warnings --no-simulate --encoding utf-8 --color never "
            + "--progress --newline --progress-delta 0.4 "
            + "--progress-template \"download:PROGRESS %(progress._percent_str)s\" "
            + "--progress-template \"postprocess:PROCESSING\" "
            + "-o \"%(title).90s [%(id)s].%(ext)s\" "
            + options + " -- https://www.youtube.com/watch?v=" + request.id;
    }

    private static bool WaitForCancel()
    {
        // Chrome may also close the input stream when the browser shuts down.
        try { return Read().action == "cancel"; }
        catch (Exception) { return true; }
    }

    private static void StopTree(Process process)
    {
        try
        {
            if (process.HasExited) return;
            // yt-dlp can have Deno and FFmpeg children. Stop the entire tree.
            var kill = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "taskkill.exe"),
                "/PID " + process.Id + " /T /F") {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            };
            using (var task = Process.Start(kill)) task.WaitForExit();
        }
        catch (InvalidOperationException) { } // Already finished.
    }

    private static object Download(Request request, string directory, string work, string arguments)
    {
        var start = new ProcessStartInfo(Path.Combine(Bin, "yt-dlp.exe"), arguments) {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = work,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8, StandardOutputEncoding = Encoding.UTF8
        };
        start.EnvironmentVariables["PATH"] = Bin + ";" + Environment.GetEnvironmentVariable("PATH");
        string error = null;
        int cancelled = 0;
        DataReceivedEventHandler line = (sender, e) => {
            if (e.Data == null) return;
            if (e.Data.StartsWith("ERROR:")) error = e.Data.Substring(6).Trim();
            if (e.Data.StartsWith("PROGRESS "))
            {
                double pct;
                bool known = double.TryParse(e.Data.Substring(9).Trim().TrimEnd('%'),
                    NumberStyles.Float, CultureInfo.InvariantCulture, out pct);
                Send(new { state = "downloading", percent = known ? (int?)pct : null });
            }
            if (e.Data == "PROCESSING") Send(new { state = "processing" });
        };

        using (var process = new Process { StartInfo = start })
        {
            process.OutputDataReceived += line;
            process.ErrorDataReceived += line;
            process.Start();
            process.StandardInput.Close();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            ThreadPool.QueueUserWorkItem(_ => {
                if (!WaitForCancel()) return;
                Interlocked.Exchange(ref cancelled, 1);
                StopTree(process);
            });
            process.WaitForExit();
            if (Volatile.Read(ref cancelled) == 1) return new { state = "cancelled" };
            if (process.ExitCode != 0)
                return new { state = "error", error = error ?? "Download failed. Check your connection and try again." };
        }

        string[] files = Directory.GetFiles(work, "*." + request.format);
        if (files.Length != 1 || new FileInfo(files[0]).Length == 0)
            throw new InvalidDataException("No file was produced. Choose a public video that has finished streaming.");

        string stem = Path.GetFileNameWithoutExtension(files[0]);
        string name = stem + "." + request.format;
        for (int i = 2; File.Exists(Path.Combine(directory, name)); i++)
            name = stem + " (" + i + ")." + request.format;
        File.Move(files[0], Path.Combine(directory, name));
        return new { state = "done", file = name, directory = directory };
    }

    private static object Run(Request request)
    {
        if (request.action == "getDestination" || request.action == "chooseDestination" || request.action == "resetDestination")
            return ConfigureDestination(request.action);

        if (request.action == "folder")
        {
            Process.Start(new ProcessStartInfo(Destination()) { UseShellExecute = true });
            return new { state = "opened" };
        }

        string arguments = Arguments(request);
        foreach (string file in new[] { "yt-dlp.exe", "deno.exe", "ffmpeg.exe", "ffprobe.exe" })
            if (!File.Exists(Path.Combine(Bin, file)))
                throw new FileNotFoundException("Missing " + file + ". Run install.cmd again.");

        string directory = Destination();
        string work = Directory.CreateDirectory(Path.Combine(directory, ".tmp-" + Guid.NewGuid().ToString("N"))).FullName;
        try { return Download(request, directory, work, arguments); }
        finally
        {
            try { Directory.Delete(work, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    [STAThread]
    public static void Main()
    {
        try { Send(Run(Read())); }
        catch (EndOfStreamException) { }
        catch (Exception e) { Send(new { state = "error", error = e.Message }); }
    }
}
