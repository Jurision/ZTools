using System;
using System.Text;
using System.Windows.Automation;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.IO;

// A short-lived accessibility client. Never synthesize keys or open the clipboard.
class PanelSelection {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [STAThread]
    static void Main(string[] args) {
        try {
            var hwnd = new IntPtr(long.Parse(args[0]));
            if (hwnd == IntPtr.Zero || GetForegroundWindow()!=hwnd) return;
            uint pid;
            GetWindowThreadProcessId(hwnd,out pid);
            var focus = AutomationElement.FocusedElement;
            if (focus == null || focus.Current.IsPassword) return;
            var root = AutomationElement.FromHandle(hwnd);
            object result=null, pattern;
            // Require the same foreground root, including cross-process browser renderers.
            var node=focus;
            for(int i=0;i<48 && node!=null && !Automation.Compare(node,root);i++)
                node=TreeWalker.RawViewWalker.GetParent(node);
            if(node==null || !Automation.Compare(node,root)) return;
            if(focus.TryGetCurrentPattern(TextPattern.Pattern,out pattern)){
                var ranges=((TextPattern)pattern).GetSelection();
                if(ranges.Length==1){
                    string value=ranges[0].GetText(32769);
                    if(!String.IsNullOrWhiteSpace(value) && value.Length<=32768)
                        result=new {type="text",text=value};
                }
            } else if(root.Current.ClassName=="CabinetWClass" && focus.Current.ProcessId==pid){
                dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
                foreach(dynamic win in shell.Windows()){
                    if((long)win.HWND!=hwnd.ToInt64()) continue;
                    var files=new List<object>();
                    foreach(dynamic item in win.Document.SelectedItems()){
                        if(files.Count>=100) return;
                        string path=item.Path;
                        if(item.IsFileSystem && Path.IsPathRooted(path))
                            files.Add(new {path=path,name=Path.GetFileName(path),isDirectory=(bool)item.IsFolder});
                    }
                    if(files.Count>0) result=new {type="file",files=files};
                    break;
                }
            }
            if(result!=null && GetForegroundWindow()==hwnd){
                Console.OutputEncoding=new UTF8Encoding(false);
                Console.Write(new JavaScriptSerializer().Serialize(result));
            }
        } catch { /* Unavailable or protected control: show favorites only. */ }
    }
}
