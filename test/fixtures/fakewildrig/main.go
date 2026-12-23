// A stand-in for wildrig.exe used by the Windows tests. It records the
// arguments it was given and exits with the next code from JAM_FAKE_CODES.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
)

func main() {
	logPath := os.Getenv("JAM_FAKE_LOG")
	run := 0
	if f, err := os.Open(logPath); err == nil {
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 1<<20), 1<<20)
		for sc.Scan() {
			run++
		}
		f.Close()
	}
	line, _ := json.Marshal(os.Args[1:])
	if f, err := os.OpenFile(logPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644); err == nil {
		f.Write(append(line, '\n'))
		f.Close()
	}
	fmt.Printf("fake wildrig run %d\n", run)
	codes := strings.Split(os.Getenv("JAM_FAKE_CODES"), ",")
	code := 0
	if run < len(codes) {
		if n, err := strconv.ParseUint(strings.TrimSpace(codes[run]), 10, 32); err == nil {
			code = int(uint32(n))
		}
	}
	os.Exit(code)
}
