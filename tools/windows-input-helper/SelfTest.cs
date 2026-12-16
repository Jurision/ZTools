using System;

/**
 * Separate console entry point: never starts the installed application's message loop.
 */
static class HelperSelfTest {
    /**
     * Reports pure state-machine checks to stdout; all files are managed by build.ps1.
     * @returns Zero on success, one on an assertion failure.
     */
    static int Main() {
        try {
            Console.WriteLine(HoldCopyPaste.Tests());
            // Exercise the real ACL and PID checks using only this isolated console process.
            var session=new SearchClickSession();
            int pid=System.Diagnostics.Process.GetCurrentProcess().Id;
            var window=new IntPtr(1);
            var panel=new IntPtr(2);
            session.Open(0,window,(uint)pid);
            using(var client=new System.IO.Pipes.NamedPipeClientStream(".","ZTools.SearchVoice."+pid,System.IO.Pipes.PipeDirection.InOut)){
                client.Connect(1000);
                if(!System.Threading.SpinWait.SpinUntil(()=>session.NeedsCheck,1000) ||
                   !session.Poll(50,window,panel) || session.Poll(60,window,panel))
                    throw new Exception("Expected one click for the local owner.");
                session.Poll(80,window,IntPtr.Zero);
                if(client.ReadByte()!=-1)throw new Exception("Expected close without a payload.");
            }
            session.Open(100,window,(uint)pid);
            session.Close();
            Console.WriteLine("PASS: local one-shot pipe and cancellation.");
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
