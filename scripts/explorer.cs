// What Explorer does with a file, from the shell functions it uses itself (scripts/desktop-open.ts). Windows
// PowerShell compiles this, as C# 5.
using System;
using System.Collections.Generic;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class Explorer {
  [ComImport, Guid("973810AE-9599-4B88-9E4D-6EE98C9552DA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEnumAssocHandlers {
    [PreserveSig] int Next(int count, out IAssocHandler handler, out int fetched);
  }

  [ComImport, Guid("F04061AC-1659-4A3F-A954-775AA57FC083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAssocHandler {
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetName();
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SHFILEINFO {
    public IntPtr hIcon;
    public int iIcon;
    public int dwAttributes;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string szTypeName;
  }

  [DllImport("shell32", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern IEnumAssocHandlers SHAssocEnumHandlers(string extension, int filter);

  [DllImport("shell32", CharSet = CharSet.Unicode)]
  static extern IntPtr SHGetFileInfo(string file, int attributes, out SHFILEINFO info, int size, int flags);

  [DllImport("shlwapi", CharSet = CharSet.Unicode)]
  static extern int AssocQueryString(int flags, int kind, string extension, string verb, StringBuilder text, ref int length);

  /// The apps in Open With.
  public static string[] Apps(string file) {
    var apps = new List<string>();
    var handlers = SHAssocEnumHandlers(Path.GetExtension(file), 0);
    IAssocHandler handler;
    int fetched;
    while (handlers.Next(1, out handler, out fetched) == 0 && fetched == 1) apps.Add(handler.GetName());
    return apps.ToArray();
  }

  /// What a double-click runs, or nothing for a type that no app opens.
  public static string Command(string file) {
    const int ASSOCF_INIT_IGNOREUNKNOWN = 0x400, ASSOCSTR_COMMAND = 1;
    var text = new StringBuilder(2048);
    var length = text.Capacity;
    AssocQueryString(ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_COMMAND, Path.GetExtension(file), null, text, ref length);
    return text.ToString();
  }

  /// The text in the Type column.
  public static string TypeName(string file) {
    const int SHGFI_TYPENAME = 0x400;
    SHFILEINFO info;
    SHGetFileInfo(file, 0, out info, Marshal.SizeOf(typeof(SHFILEINFO)), SHGFI_TYPENAME);
    return info.szTypeName;
  }

  /// The icon, as an address that a browser shows.
  public static string Icon(string file) {
    const int SHGFI_ICON = 0x100;
    SHFILEINFO info;
    SHGetFileInfo(file, 0, out info, Marshal.SizeOf(typeof(SHFILEINFO)), SHGFI_ICON);
    var png = new MemoryStream();
    System.Drawing.Icon.FromHandle(info.hIcon).ToBitmap().Save(png, ImageFormat.Png);
    return "data:image/png;base64," + Convert.ToBase64String(png.ToArray());
  }
}
