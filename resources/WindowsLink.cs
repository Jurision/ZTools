using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

// Use Unicode shell APIs even when Windows Script Host would use the ANSI code page.
// The order of these methods is the IShellLinkW vtable. We never call Resolve or launch a target.
[ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IZToolsLink {
    void GetPath([Out,MarshalAs(UnmanagedType.LPWStr)] StringBuilder path,int size,IntPtr findData,uint flags);
    void GetIDList(out IntPtr id);
    void SetIDList(IntPtr id);
    void GetDescription(IntPtr description,int size);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string description);
    void GetWorkingDirectory([Out,MarshalAs(UnmanagedType.LPWStr)] StringBuilder path,int size);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
    void GetArguments([Out,MarshalAs(UnmanagedType.LPWStr)] StringBuilder args,int size);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
    void GetHotkey(out short hotkey);
    void SetHotkey(short hotkey);
    void GetShowCmd(out int show);
    void SetShowCmd(int show);
    void GetIconLocation(IntPtr path,int size,out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path,int index);
    void SetRelativePath(IntPtr path,uint reserved);
    void Resolve(IntPtr window,uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
}
public sealed class ZToolsLink {
    public string TargetPath, WorkingDirectory, Arguments;
    public int WindowStyle;
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern uint GetLongPathNameW(string path,StringBuilder output,uint length);

    /**
     * Expand existing short ancestors without requiring a leaf executable to still exist.
     * @param path Local absolute path, or an empty/virtual target.
     * @returns A comparison path, retaining unresolved portions.
     */
    public static string Canonical(string path) {
        if (String.IsNullOrEmpty(path) || path.Length<3 || path[1]!=':' || (path[2]!='\\' && path[2]!='/')) return path;
        string full=Path.GetFullPath(path);
        if(full.IndexOf('~')<0 || new DriveInfo(full.Substring(0,3)).DriveType!=DriveType.Fixed) return full;
        string tail="";
        var buffer=new StringBuilder(32768);
        for(string p=full;p!=null;p=Path.GetDirectoryName(p)){
            uint n=GetLongPathNameW(p,buffer,(uint)buffer.Capacity);
            if(n>0 && n<buffer.Capacity) return tail.Length==0 ? buffer.ToString() : Path.Combine(buffer.ToString(),tail);
            tail=tail.Length==0 ? Path.GetFileName(p) : Path.Combine(Path.GetFileName(p),tail);
        }
        return full;
    }

    /**
     * Read a local link without resolving or invoking it.
     * @param file Existing shortcut.
     * @returns Target and launch settings for in-process comparison only.
     */
    public static ZToolsLink Read(string file) {
        object instance=Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
        try {
            ((IPersistFile)instance).Load(file,0);
            var link=(IZToolsLink)instance;
            var data=new ZToolsLink();
            var buffer=new StringBuilder(32768);
            link.GetPath(buffer,buffer.Capacity,IntPtr.Zero,4);
            data.TargetPath=Canonical(Environment.ExpandEnvironmentVariables(buffer.ToString()));
            buffer.Clear();
            link.GetWorkingDirectory(buffer,buffer.Capacity);
            data.WorkingDirectory=Canonical(Environment.ExpandEnvironmentVariables(buffer.ToString()));
            buffer.Clear();
            link.GetArguments(buffer,buffer.Capacity);
            data.Arguments=buffer.ToString();
            link.GetShowCmd(out data.WindowStyle);
            return data;
        } finally { Marshal.FinalReleaseComObject(instance); }
    }

    /**
     * Preserve unrelated link attributes when redirecting a managed shortcut.
     * @param file Link location.
     * @param target New executable, or empty for a targetless fixture.
     * @param working Working directory.
     * @param args Optional replacement arguments.
     * @param show Optional show command, zero to preserve.
     * @param description Optional new description.
     * @returns No value.
     */
    public static void Save(string file,string target,string working,string args,int show,string description) {
        object instance=Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
        try {
            var storage=(IPersistFile)instance;
            if(File.Exists(file)) storage.Load(file,0);
            var link=(IZToolsLink)instance;
            if(!String.IsNullOrEmpty(target)){
                link.SetPath(target);
                link.SetIconLocation(target,0);
            }
            link.SetWorkingDirectory(working);
            if(!String.IsNullOrEmpty(args)) link.SetArguments(args);
            if(show>0) link.SetShowCmd(show);
            if(!String.IsNullOrEmpty(description)) link.SetDescription(description);
            storage.Save(file,true);
        } finally { Marshal.FinalReleaseComObject(instance); }
    }
}
