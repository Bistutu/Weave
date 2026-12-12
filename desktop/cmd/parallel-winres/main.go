// Command parallel-winres prepares the Windows icon and version information on the build machine.
package main

import (
	"errors"
	"fmt"
	"image/png"
	"log"
	"os"
	"strconv"
	"strings"

	"github.com/tc-hib/winres"
	"github.com/tc-hib/winres/version"
)

const productName = "Weave"

func main() {
	log.SetFlags(0)
	var err error
	switch {
	case len(os.Args) == 6 && os.Args[1] == "generate":
		err = writeResource(os.Args[2], os.Args[3], os.Args[4], os.Args[5])
	case len(os.Args) == 4 && os.Args[1] == "verify":
		err = verifyResource(os.Args[2], os.Args[3])
	default:
		log.Fatal("usage: parallel-winres generate arch version icon.png output.syso | verify version Weave.exe")
	}
	if err != nil {
		log.Fatal(err)
	}
}

func versionWords(release string) ([4]uint16, error) {
	var words [4]uint16
	parts := strings.Split(release, ".")
	if len(parts) != len(words) {
		return words, fmt.Errorf("expected major.minor.patch.build version, got %q", release)
	}
	for i, part := range parts {
		value, err := strconv.ParseUint(part, 10, 16)
		if err != nil || strconv.FormatUint(value, 10) != part {
			return words, fmt.Errorf("invalid 16-bit version component %q", part)
		}
		words[i] = uint16(value)
	}
	return words, nil
}

func writeResource(architecture, release, iconPath, destination string) error {
	if _, err := versionWords(release); err != nil {
		return err
	}
	arches := map[string]winres.Arch{"amd64": winres.ArchAMD64, "arm64": winres.ArchARM64}
	arch, ok := arches[architecture]
	if !ok {
		return fmt.Errorf("unsupported Windows architecture %q", architecture)
	}
	file, err := os.Open(iconPath)
	if err != nil {
		return err
	}
	defer file.Close()
	image, err := png.Decode(file)
	if err != nil {
		return err
	}
	icon, err := winres.NewIconFromResizedImage(image, []int{128, 64, 48, 32, 24, 16})
	if err != nil {
		return err
	}

	var resources winres.ResourceSet
	if err := resources.SetIcon(winres.ID(1), icon); err != nil {
		return err
	}
	var info version.Info
	for key, value := range map[string]string{
		version.OriginalFilename: "Weave.exe",
		version.ProductName:      productName,
		version.FileDescription:  productName,
	} {
		if err := info.Set(version.LangNeutral, key, value); err != nil {
			return err
		}
	}
	info.SetFileVersion(release)
	info.SetProductVersion(release)
	resources.SetVersionInfo(info)

	output, err := os.Create(destination)
	if err != nil {
		return err
	}
	writeErr := resources.WriteObject(output, arch)
	closeErr := output.Close()
	if writeErr != nil {
		return writeErr
	}
	return closeErr
}

func verifyResource(release, executable string) error {
	expected, err := versionWords(release)
	if err != nil {
		return err
	}
	file, err := os.Open(executable)
	if err != nil {
		return err
	}
	defer file.Close()
	resources, err := winres.LoadFromEXE(file)
	if err != nil {
		return err
	}
	if _, err := resources.GetIcon(winres.ID(1)); err != nil {
		return fmt.Errorf("read embedded icon: %w", err)
	}
	info, err := version.FromBytes(resources.Get(winres.RT_VERSION, winres.ID(1), version.LangNeutral))
	if err != nil {
		return fmt.Errorf("read embedded version: %w", err)
	}
	metadata := info.Table()[version.LangNeutral]
	if info.ProductVersion != expected || info.FileVersion != expected || metadata == nil ||
		(*metadata)[version.ProductVersion] != release || (*metadata)[version.FileVersion] != release ||
		(*metadata)[version.ProductName] != productName {
		return errors.New("the executable's product metadata does not match the release")
	}
	fmt.Printf("Read Windows icon and product version %s from %s\n", release, executable)
	return nil
}
