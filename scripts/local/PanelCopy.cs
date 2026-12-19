using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Diagnostics;

// A single explicit copy transaction. Never empty the clipboard to probe for a change.
internal static class PanelCopy {
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern bool EmptyClipboard();
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern uint EnumClipboardFormats(uint previous);
    [DllImport("user32.dll")] static extern int CountClipboardFormats();
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);
    [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
    [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format,IntPtr data);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClipboardFormatName(uint format,StringBuilder name,int length);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr data);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags,UIntPtr size);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr data);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [StructLayout(LayoutKind.Sequential)]
    struct Key {public ushort vk,scan; public uint flags,time; public UIntPtr extra;}
    [StructLayout(LayoutKind.Sequential)]
    struct Input {public uint type; public Key key; public long padding;}
    [DllImport("user32.dll")] static extern uint SendInput(uint count,Input[] data,int size);

    /**
     * Reject shell consoles and protected controls before copying.
     * @param app Process base name.
     * @param cls Owner window class.
     * @param chain Focused control and parents.
     * @returns True for a blocked or sensitive context.
     */
    internal static bool Blocked(string app,string cls,List<AutomationElement> chain){
        string id=(app+" "+cls).ToLowerInvariant();
        foreach(var name in new[]{"terminal","consolewindowclass","cascadia","mintty","conemu","powershell","pwsh","putty","wezterm","alacritty","windowsterminal","cmd.exe","tabby","xshell"})
            if(id.Contains(name))return true;
        foreach(var node in chain){
            string type=(node.Current.ClassName+" "+node.Current.AutomationId).ToLowerInvariant();
            if(node.Current.IsPassword || type.Contains("terminal") || type.Contains("xterm") || type.Contains("password"))return true;
        }
        return false;
    }

    /**
     * Require restorable global memory instead of copying opaque GDI or owner-managed handles.
     * @param id Clipboard format.
     * @param name Registered format name.
     * @returns Whether this format has a known transferable byte representation.
     */
    internal static bool Supported(uint id,string name){
        if(id<49152) return id==1 || id==7 || id==8 || id==13 || id==15 || id==16 || id==17;
        switch(name.ToLowerInvariant()){
            case "html format": case "rich text format": case "rich text format without objects":
            case "png": case "image/png": case "text/html": case "text/plain": case "text/plain;charset=utf-8":
            case "preferred dropeffect": case "shell idlist array": case "filename": case "filenamew":
            case "uniformresourcelocator": case "uniformresourcelocatorw": case "chromium web custom mime data format map":
            case "canincludeinclipboardhistory": case "canuploadtocloudclipboard": case "excludeclipboardcontentfrommonitorprocessing":
            case "locale": case "text/x-moz-url": case "csv": case "utf8_string": return true;
        }
        return false;
    }

    /**
     * Reserve copies of every original format before sending a key. Abort on unknown formats.
     * @param saved Handles owned by this process until restored or released.
     * @returns Whether a complete snapshot was made.
     */
    static bool Save(Dictionary<uint,IntPtr> saved){
        int count=CountClipboardFormats(),seen=0;
        long budget=32*1024*1024;
        for(uint id=EnumClipboardFormats(0);id!=0;id=EnumClipboardFormats(id)){
            if(++seen>64)return false;
            // Windows automatically synthesizes CF_BITMAP when a packed DIB is present.
            if(id==2 && (IsClipboardFormatAvailable(8)||IsClipboardFormatAvailable(17)))continue;
            var name=new StringBuilder(256);
            if(id>=49152) GetClipboardFormatName(id,name,256);
            if(!Supported(id,name.ToString()))return false;
            var data=GetClipboardData(id);
            if(data==IntPtr.Zero)return false;
            ulong length=GlobalSize(data).ToUInt64();
            if(length==0 || length>(ulong)budget)return false;
            budget-=(long)length;
            var copy=GlobalAlloc(0x42,(UIntPtr)length);
            if(copy==IntPtr.Zero)return false;
            saved.Add(id,copy);
            var a=GlobalLock(data);var b=GlobalLock(copy);
            try{
                if(a==IntPtr.Zero || b==IntPtr.Zero)return false;
                var bytes=new byte[(int)length];
                Marshal.Copy(a,bytes,0,bytes.Length);
                Marshal.Copy(bytes,0,b,bytes.Length);
            }finally{if(a!=IntPtr.Zero)GlobalUnlock(data);if(b!=IntPtr.Zero)GlobalUnlock(copy);}
        }
        return seen==count;
    }

    /**
     * Return only a new, bounded, plain text selection.
     * @returns Text or null. The caller owns the clipboard lock.
     */
    static string Text(){
        if(!IsClipboardFormatAvailable(13)||IsClipboardFormatAvailable(15))return null;
        var data=GetClipboardData(13);
        if(data==IntPtr.Zero)return null;
        var size=GlobalSize(data).ToUInt64();
        if(size<2 || size>131072)return null;
        var ptr=GlobalLock(data);
        if(ptr==IntPtr.Zero)return null;
        try{
            string s=Marshal.PtrToStringUni(ptr,(int)size/2);
            int end=s.IndexOf('\0');
            return end>0 && end<=32768 ? s.Substring(0,end) : null;
        }finally{GlobalUnlock(data);}
    }

    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex,string cls,string title,int style,int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr module,IntPtr data);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr handle);

    /**
     * Avoid treating stale text or an unrelated clipboard write as the user's selection.
     * @param before Initial sequence.
     * @param after Observed sequence under lock.
     * @param expected Original process.
     * @param actual New clipboard owner's process.
     * @returns True only for a new copy from the exact target.
     */
    internal static bool Fresh(uint before,uint after,uint expected,uint actual){
        return before!=0 && after!=0 && after!=before && expected!=0 && actual==expected;
    }

    /**
     * Restore only while holding the same clipboard lock used to validate the write.
     * @param saved Independent copies retained before the operation.
     * @returns Whether all formats moved to Windows.
     */
    static bool Restore(Dictionary<uint,IntPtr> saved){
        if(!EmptyClipboard())return false;
        bool ok=true;
        foreach(var id in new List<uint>(saved.Keys)){
            if(SetClipboardData(id,saved[id])==IntPtr.Zero)ok=false;
            else saved.Remove(id);
        }
        return ok;
    }

    /**
     * Consume a clipboard write under the same lock used to verify its owner.
     * @param before Snapshot sequence.
     * @param after Current sequence.
     * @param expected Expected source PID.
     * @param actual Clipboard owner PID.
     * @param read Read the bounded text.
     * @param restore Transfer the original snapshot back to the OS.
     * @returns Local result or status without exposing old data.
     */
    internal static object Complete(uint before,uint after,uint expected,uint actual,Func<string> read,Func<bool> restore){
        if(!Fresh(before,after,expected,actual))return new {error="changed"};
        string text=null;
        bool ok=false;
        try{ text=read(); }
        finally{ok=restore();}
        if(!ok)return new {error="restore"};
        if(!String.IsNullOrWhiteSpace(text))return new {type="text",text=text};
        return new {error="empty"};
    }

    /**
     * Send Ctrl+C once after foreground checks. Never use a clipboard marker or retry the keys.
     * @param window Verified source window.
     * @param pid Verified source process.
     * @param focus Verified non-password focus.
     * @returns Selection or non-sensitive status.
     */
    internal static object Capture(IntPtr window,uint pid,AutomationElement focus){
        var saved=new Dictionary<uint,IntPtr>();
        var helper=CreateWindowEx(0,"STATIC","",0,0,0,0,0,new IntPtr(-3),IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
        if(helper==IntPtr.Zero)return null;
        try{
            uint seq;
            if(!OpenClipboard(helper))return new {error="busy"};
            try{
                if(!Save(saved))return new {error="formats"};
                seq=GetClipboardSequenceNumber();
            }finally{CloseClipboard();}
            foreach(int key in new[]{1,2,4,16,17,18,67,91,92})
                if(GetAsyncKeyState(key)<0)return new {error="busy"};
            if(seq==0 || !Automation.Compare(focus,AutomationElement.FocusedElement) ||
               focus.Current.IsPassword || GetClipboardSequenceNumber()!=seq || !PanelSelection.Same(window,pid))return null;
            var keys=new Input[4];
            for(int i=0;i<keys.Length;i++){
                keys[i].type=1;
                keys[i].key.vk=(ushort)((i==0||i==3)?17:67);
                keys[i].key.flags=i>=2 ? 2u : 0u;
            }
            // Release any partial synthetic key chord before returning.
            int stride=Marshal.SizeOf(typeof(Input));
            uint sent=SendInput(4,keys,stride);
            if(sent!=4){
                if(sent==2)SendInput(2,new[]{keys[2],keys[3]},stride);
                else if(sent!=0)SendInput(1,new[]{keys[3]},stride);
                return null;
            }
            var timer=Stopwatch.StartNew();
            // Wait for the owner to finish writing. Do not restore over another application's copy.
            while(timer.ElapsedMilliseconds<850){
                Thread.Sleep(12);
                if(!PanelSelection.Same(window,pid))return null;
                if(GetClipboardSequenceNumber()==seq || !OpenClipboard(helper))continue;
                try{
                    uint owner;
                    GetWindowThreadProcessId(GetClipboardOwner(),out owner);
                    return Complete(seq,GetClipboardSequenceNumber(),pid,owner,Text,()=>Restore(saved));
                }finally{CloseClipboard();}
            }
            return new {error="empty"};
        }finally{
            foreach(var data in saved.Values)GlobalFree(data);
            DestroyWindow(helper);
        }
    }
}
