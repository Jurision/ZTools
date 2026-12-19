using System;
using System.Text;
using System.Windows.Automation;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Diagnostics;

// Read-only by default. Only the explicit panel button supplies the copy capability.
class PanelSelection {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent,IntPtr child);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point pos);
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    /**
     * Verify the foreground window again immediately before accessing its selection.
     * @param window Initial foreground handle.
     * @param pid Initial owner.
     * @returns Whether the same foreground process still owns this handle.
     */
    internal static bool Same(IntPtr window, uint pid) {
        uint current;
        return pid!=0 && window==GetForegroundWindow() && GetWindowThreadProcessId(window,out current)!=0 && current==pid;
    }

    /**
     * Collect controls only inside the requested window, including nested browser renderers.
     * @param node Focus or pointer hit.
     * @param root Foreground window element.
     * @returns Validated nearest-first controls, or null for protected or unrelated trees.
     */
    internal static List<AutomationElement> Chain(AutomationElement node, AutomationElement root) {
        var chain=new List<AutomationElement>();
        var owner=new IntPtr(root.Current.NativeWindowHandle);
        bool verified=false;
        for(int n=0;node!=null && n<64;n++){
            if(node.Current.IsPassword) return null;
            var child=new IntPtr(node.Current.NativeWindowHandle);
            if(Automation.Compare(node,root) || (child!=IntPtr.Zero && child==owner)){
                chain.Add(node);
                return chain;
            }
            // Some native providers have a valid child HWND but an incomplete UIA parent chain.
            if(child!=IntPtr.Zero){
                if(!IsChild(owner,child))break;
                verified=true;
            }
            chain.Add(node);
            node=TreeWalker.RawViewWalker.GetParent(node);
        }
        return verified ? chain : null;
    }

    /**
     * Inspect the selection only, never an entire document or the control's Value.
     * @param chain Validated controls.
     * @returns Text or null when no single supported selection exists.
     */
    internal static string Read(List<AutomationElement> chain) {
        if(chain==null) return null;
        foreach(var item in chain){
            try {
                object pattern;
                if(!item.TryGetCurrentPattern(TextPattern.Pattern,out pattern)) continue;
                var ranges=((TextPattern)pattern).GetSelection();
                if(ranges.Length>1) return null;
                if(ranges.Length==0) continue;
                string value=ranges[0].GetText(32769);
                if(!String.IsNullOrWhiteSpace(value)) return value.Length<=32768 ? value : null;
            } catch (ElementNotAvailableException) { return null; }
              catch (InvalidOperationException) { /* A provider may advertise an unavailable pattern. */ }
              catch (COMException) { /* Try the document ancestor. */ }
        }
        return null;
    }

    /**
     * Keep Explorer selection handling independent of keyboard copy.
     * @param hwnd Original Explorer window.
     * @returns Local filesystem choices, if any.
     */
    static object Files(IntPtr hwnd) {
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
        foreach(dynamic win in shell.Windows()){
            if((long)win.HWND!=hwnd.ToInt64()) continue;
            var files=new List<object>();
            foreach(dynamic item in win.Document.SelectedItems()){
                if(files.Count>=100) return null;
                string path=item.Path;
                if(item.IsFileSystem && Path.IsPathRooted(path))
                    files.Add(new {path=path,name=Path.GetFileName(path),isDirectory=(bool)item.IsFolder});
            }
            if(files.Count>0) return new {type="file",files=files};
            break;
        }
        return null;
    }

    /**
     * Only normal probes try document and pointer ancestors. Copy requires user interaction.
     * @param args Foreground handle and optional explicit copy mode plus its expected PID.
     * @returns No output on normal miss, otherwise a bounded JSON response.
     */
    [STAThread]
    static void Main(string[] args) {
        bool manual=args.Length==3 && args[1]=="copy";
        try {
            if(args.Length!=1 && !manual) return;
            SetProcessDPIAware();
            var hwnd=new IntPtr(long.Parse(args[0]));
            uint pid;
            GetWindowThreadProcessId(hwnd,out pid);
            if(!Same(hwnd,pid) || (manual && pid!=uint.Parse(args[2]))) return;
            var root=AutomationElement.FromHandle(hwnd);
            var focus=AutomationElement.FocusedElement;
            var chain=Chain(focus,root);
            if(chain==null) return;
            object result=null;
            bool explorer=root.Current.ClassName=="CabinetWClass";
            if(manual){
                // Recheck the focused control after the panel releases focus.
                string app=Process.GetProcessById((int)pid).ProcessName;
                if(explorer || PanelCopy.Blocked(app,root.Current.ClassName,chain)) return;
                result=PanelCopy.Capture(hwnd,pid,focus);
            } else {
                string value=Read(chain);
                if(value==null && explorer && focus.Current.ProcessId==pid) result=Files(hwnd);
                if(value==null && !explorer && Same(hwnd,pid)){
                    Point cursor;
                    if(GetCursorPos(out cursor)){
                        var hit=AutomationElement.FromPoint(new System.Windows.Point(cursor.x,cursor.y));
                        if(hit!=null && !Automation.Compare(hit,focus)) value=Read(Chain(hit,root));
                    }
                    // A newly attached Chromium accessibility tree can populate selection slightly later.
                    if(value==null && chain.Exists(x=>x.Current.ControlType==ControlType.Document)){
                        Thread.Sleep(45);
                        if(Same(hwnd,pid)) value=Read(Chain(AutomationElement.FocusedElement,root));
                    }
                }
                if(value!=null) result=new {type="text",text=value};
            }
            if(result!=null && Same(hwnd,pid)){
                Console.OutputEncoding=new UTF8Encoding(false);
                Console.Write(new JavaScriptSerializer().Serialize(result));
            }
        } catch { /* Fail closed on inaccessible or reparented controls. */ }
    }
}
