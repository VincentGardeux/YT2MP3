using System;
using System.IO;
using System.Runtime.InteropServices;

// Use the Windows shell's folder dialog so users can browse, paste a path or create a folder.
internal static class FolderPicker
{
    private const uint PickFolders = 0x20, ForceFileSystem = 0x40, PathMustExist = 0x800;
    private const uint FileSystemPath = 0x80058000;
    private const int Cancelled = unchecked((int)0x800704C7);

    public static string Choose(string current)
    {
        var dialog = (IFileDialog)new FileOpenDialog();
        dialog.SetOptions(dialog.GetOptions() | PickFolders | ForceFileSystem | PathMustExist);
        dialog.SetTitle("Choose the YT2MP3 download folder");
        if (Directory.Exists(current))
        {
            Guid iid = typeof(IShellItem).GUID;
            IShellItem initial;
            if (SHCreateItemFromParsingName(current, IntPtr.Zero, ref iid, out initial) == 0)
                dialog.SetFolder(initial);
        }

        int result = dialog.Show(IntPtr.Zero);
        if (result == Cancelled) return null;
        Marshal.ThrowExceptionForHR(result);
        return dialog.GetResult().GetDisplayName(FileSystemPath);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHCreateItemFromParsingName(string path, IntPtr context,
        ref Guid iid, out IShellItem item);

    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    private class FileOpenDialog { }

    // Keep the native method order, including slots for unused methods.
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes();
        void SetFileTypeIndex();
        void GetFileTypeIndex();
        void Advise();
        void Unadvise();
        void SetOptions(uint flags);
        uint GetOptions();
        void SetDefaultFolder();
        void SetFolder(IShellItem folder);
        void GetFolder();
        void GetCurrentSelection();
        void SetFileName();
        void GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel();
        void SetFileNameLabel();
        IShellItem GetResult();
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler();
        void GetParent();
        [return: MarshalAs(UnmanagedType.LPWStr)] string GetDisplayName(uint kind);
    }
}
